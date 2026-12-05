import Accelerate
import CoreAudio
import Darwin
import Foundation

/// Core Audio reports failures as OSStatus values.
private struct AudioCaptureError: Error {
    let status: OSStatus
}

/// Stop setup at the first failed Core Audio operation.
private func check(_ status: OSStatus) throws {
    if status != noErr { throw AudioCaptureError(status: status) }
}

/// 统一汇集 stdin 关闭、管道中断与 Core Audio 异常的退出信号。
private final class StopSignal {
    private let lock = NSLock()
    private let semaphore = DispatchSemaphore(value: 0)
    private var stopped = false
    private var serviceRestarted = false
    private var failed = false

    var isStopped: Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopped
    }

    var didServiceRestart: Bool {
        lock.lock()
        defer { lock.unlock() }
        return serviceRestarted
    }

    var didFail: Bool {
        lock.lock()
        defer { lock.unlock() }
        return failed
    }

    func trigger(serviceRestarted: Bool = false, failed: Bool = false) {
        lock.lock()
        let shouldSignal = !stopped
        stopped = true
        if serviceRestarted { self.serviceRestarted = true }
        if failed { self.failed = true }
        lock.unlock()
        if shouldSignal { semaphore.signal() }
    }

    func wait() {
        semaphore.wait()
    }
}

/// Buffer only the most recent input window for the spectrum calculation.
private final class AudioSpectrum {
    static let size = 4096

    private let lock = NSLock()
    private var ring = [Float](repeating: 0, count: size)
    private var head = 0
    private var hasInput = false

    private var sampleRate: Double
    private let transform: vDSP_DFT_Setup
    private var samples = [Float](repeating: 0, count: size)
    private var window = [Float](repeating: 0, count: size)
    private let zeros = [Float](repeating: 0, count: size)
    private var real = [Float](repeating: 0, count: size)
    private var imaginary = [Float](repeating: 0, count: size)
    private var powers: [Float]
    private var sentSilence = false
    // Some output devices deliver buffers less often than the 32 ms display interval.
    private var emptyIntervals = 0

    /// Allocate the transform buffers once, outside the capture callback.
    init(sampleRate: Double) throws {
        guard let transform = vDSP_DFT_zop_CreateSetup(nil, vDSP_Length(Self.size), .FORWARD) else {
            throw AudioCaptureError(status: kAudioHardwareUnspecifiedError)
        }
        self.transform = transform
        self.sampleRate = sampleRate
        let bins = max(1, min(Self.size / 2, Int(ceil(12_000 * Double(Self.size) / sampleRate))))
        powers = [Float](repeating: 0, count: bins)
        vDSP_hann_window(&window, vDSP_Length(Self.size), Int32(vDSP_HANN_NORM))
    }

    deinit {
        vDSP_DFT_DestroySetup(transform)
    }

    /// 采样率随蓝牙/输出设备切换变化时原地调整频段数量，避免重建聚合设备。
    func updateSampleRate(_ nextRate: Double) {
        guard nextRate.isFinite, nextRate > 0, nextRate != sampleRate else { return }
        sampleRate = nextRate
        let bins = max(1, min(Self.size / 2, Int(ceil(12_000 * Double(Self.size) / nextRate))))
        powers = [Float](repeating: 0, count: bins)
    }

    /// Copy mono samples without waiting on the non-realtime spectrum worker.
    func append(_ input: UnsafePointer<AudioBufferList>) {
        let buffer = input.pointee.mBuffers
        guard let data = buffer.mData, lock.try() else { return }
        defer { lock.unlock() }
        let source = data.assumingMemoryBound(to: Float.self)
        let count = Int(buffer.mDataByteSize) / MemoryLayout<Float>.stride
        guard count > 0 else { return }
        for index in max(0, count - Self.size)..<count {
            ring[head] = source[index]
            head = (head + 1) % Self.size
        }
        hasInput = true
    }

    /// Send magnitude-squared FFT bins and RMS. Raw PCM stays in the helper.
    func publish() -> Bool {
        lock.lock()
        let received = hasInput
        if received {
            for index in samples.indices {
                samples[index] = ring[(head + index) % Self.size]
            }
            hasInput = false
        }
        lock.unlock()

        var rms: Float = 0
        if received {
            emptyIntervals = 0
            vDSP_rmsqv(samples, 1, &rms, vDSP_Length(Self.size))
        } else if emptyIntervals < 4 {
            emptyIntervals += 1
            return true
        }
        if rms.isFinite && rms > 0.008 {
            vDSP_vmul(samples, 1, window, 1, &samples, 1, vDSP_Length(Self.size))
            vDSP_DFT_Execute(transform, samples, zeros, &real, &imaginary)
            for index in powers.indices {
                powers[index] = real[index] * real[index] + imaginary[index] * imaginary[index]
            }
            sentSilence = false
        } else {
            guard !sentSilence else { return true }
            rms = 0
            powers = [Float](repeating: 0, count: powers.count)
            sentSilence = true
        }
        let encoded = powers.withUnsafeBytes { Data($0).base64EncodedString() }
        let line = "\(sampleRate / Double(Self.size)) \(rms) \(encoded)\n"
        do {
            try FileHandle.standardOutput.write(contentsOf: Data(line.utf8))
            return true
        } catch {
            return false
        }
    }
}

/// 读取并校验单声道 32 位浮点 PCM 采集格式。
@available(macOS 14.2, *)
private func readTapFormat(_ tap: AudioObjectID) throws -> AudioStreamBasicDescription {
    var formatAddress = AudioObjectPropertyAddress(
        mSelector: kAudioTapPropertyFormat,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var format = AudioStreamBasicDescription()
    var formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    try check(AudioObjectGetPropertyData(tap, &formatAddress, 0, nil, &formatSize, &format))
    guard format.mSampleRate.isFinite, format.mSampleRate > 0,
          format.mFormatID == kAudioFormatLinearPCM,
          format.mChannelsPerFrame == 1, format.mBitsPerChannel == 32,
          format.mFormatFlags & kAudioFormatFlagIsFloat != 0 else {
        throw AudioCaptureError(status: kAudioHardwareUnsupportedOperationError)
    }
    return format
}

/// 注册全局作用域属性监听，返回释放闭包；coreaudiod 重启时跳过移除避免调用失效对象。
private func observeProperty(
    _ object: AudioObjectID,
    selector: AudioObjectPropertySelector,
    queue: DispatchQueue,
    stopSignal: StopSignal,
    handler: @escaping () -> Void
) -> () -> Void {
    var address = AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    let block: AudioObjectPropertyListenerBlock = { _, _ in handler() }
    let registered = AudioObjectAddPropertyListenerBlock(object, &address, queue, block) == noErr
    return {
        if registered && !stopSignal.didServiceRestart {
            var removeAddress = address
            AudioObjectRemovePropertyListenerBlock(object, &removeAddress, queue, block)
        }
        queue.sync {}
    }
}

/// Capture the system playback mix without changing its route or mute state.
@available(macOS 14.2, *)
private func capture() throws -> Bool {
    let controlQueue = DispatchQueue(label: "dev.hypha.zeus.conversation-audio.control")
    let stopSignal = StopSignal()

    // 在进入 Core Audio 建设备前先监听父进程 stdin 关闭，避免已退订的实例继续创建聚合设备。
    let stdinFlags = fcntl(STDIN_FILENO, F_GETFL)
    if stdinFlags >= 0 { _ = fcntl(STDIN_FILENO, F_SETFL, stdinFlags | O_NONBLOCK) }
    let stdinSource = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: controlQueue)
    stdinSource.setEventHandler {
        var byte: UInt8 = 0
        let count = Darwin.read(STDIN_FILENO, &byte, 1)
        if count == 0 || (count < 0 && errno != EINTR && errno != EAGAIN) {
            stdinSource.cancel()
            stopSignal.trigger()
        }
    }
    stdinSource.resume()
    defer {
        stdinSource.cancel()
        controlQueue.sync {}
    }

    // 监听 coreaudiod 服务重启；重启后旧对象 ID 全部失效，直接跳过清理并退出交由主进程退避重建。
    let releaseServiceListener = observeProperty(
        AudioObjectID(kAudioObjectSystemObject),
        selector: kAudioHardwarePropertyServiceRestarted,
        queue: controlQueue,
        stopSignal: stopSignal
    ) {
        stopSignal.trigger(serviceRestarted: true, failed: true)
    }
    defer { releaseServiceListener() }

    if stopSignal.isStopped { return !stopSignal.didFail }

    let description = CATapDescription(monoGlobalTapButExcludeProcesses: [])
    description.name = "Zeus Conversation Audio"
    description.isPrivate = true
    description.muteBehavior = .unmuted
    var tap = AudioObjectID(kAudioObjectUnknown)
    try check(AudioHardwareCreateProcessTap(description, &tap))
    defer {
        if !stopSignal.didServiceRestart { AudioHardwareDestroyProcessTap(tap) }
    }
    if stopSignal.isStopped { return !stopSignal.didFail }

    let format = try readTapFormat(tap)
    let spectrum = try AudioSpectrum(sampleRate: format.mSampleRate)
    let queue = DispatchQueue(label: "dev.hypha.zeus.conversation-audio")

    let releaseTapFormatListener = observeProperty(
        tap,
        selector: kAudioTapPropertyFormat,
        queue: controlQueue,
        stopSignal: stopSignal
    ) {
        guard !stopSignal.isStopped else { return }
        if let nextFormat = try? readTapFormat(tap) {
            queue.async { spectrum.updateSampleRate(nextFormat.mSampleRate) }
        } else {
            stopSignal.trigger(failed: true)
        }
    }
    defer { releaseTapFormatListener() }

    // This private input device contains only the tap and is never set as a system device.
    let configuration: [String: Any] = [
        kAudioAggregateDeviceNameKey: "Zeus Conversation Audio",
        kAudioAggregateDeviceUIDKey: UUID().uuidString,
        kAudioAggregateDeviceIsPrivateKey: true,
        kAudioAggregateDeviceTapAutoStartKey: true,
        kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: description.uuid.uuidString]],
    ]
    var device = AudioObjectID(kAudioObjectUnknown)
    try check(AudioHardwareCreateAggregateDevice(configuration as CFDictionary, &device))
    defer {
        if !stopSignal.didServiceRestart { AudioHardwareDestroyAggregateDevice(device) }
    }
    if stopSignal.isStopped { return !stopSignal.didFail }

    let releaseDeviceAliveListener = observeProperty(
        device,
        selector: kAudioDevicePropertyDeviceIsAlive,
        queue: controlQueue,
        stopSignal: stopSignal
    ) {
        guard !stopSignal.isStopped else { return }
        var isAlive: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceIsAlive,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        if AudioObjectGetPropertyData(device, &addr, 0, nil, &size, &isAlive) != noErr || isAlive == 0 {
            stopSignal.trigger(failed: true)
        }
    }
    defer { releaseDeviceAliveListener() }

    var ioProc: AudioDeviceIOProcID?
    try check(AudioDeviceCreateIOProcIDWithBlock(&ioProc, device, nil) { _, input, _, _, _ in
        spectrum.append(input)
    })
    guard let ioProc else { throw AudioCaptureError(status: kAudioHardwareUnspecifiedError) }
    defer {
        if !stopSignal.didServiceRestart { AudioDeviceDestroyIOProcID(device, ioProc) }
    }
    try check(AudioDeviceStart(device, ioProc))
    defer {
        if !stopSignal.didServiceRestart { AudioDeviceStop(device, ioProc) }
    }

    // The pipe stays open while the owning Zeus process has a visible subscriber.
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: .milliseconds(32), leeway: .milliseconds(4))
    timer.setEventHandler {
        if !spectrum.publish() { stopSignal.trigger() }
    }
    timer.resume()
    stopSignal.wait()
    queue.sync { timer.cancel() }
    return !stopSignal.didFail
}

/// A closed parent pipe ends capture, including when Zeus exits unexpectedly.
@main
private enum ConversationAudio {
    static func main() {
        guard #available(macOS 14.2, *) else { exit(EXIT_FAILURE) }
        signal(SIGPIPE, SIG_IGN)
        do {
            if try !capture() { exit(EXIT_FAILURE) }
        } catch {
            exit(EXIT_FAILURE)
        }
    }
}
