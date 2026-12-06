import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Button } from '../ui/Button.js';
import { useWindowDocument } from '../ui/windowDocument.js';
import { selectionFromEffectiveServiceTier, serviceTierOptions, serviceTierPickerValue } from './serviceTierSelection.js';
import type { CodexTaskPushModelCapability, NativeServiceTierSelection } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';

type EnergyMode = 'calm' | 'fast' | 'ultra';

interface EnergyParticle {
  x: number;
  y: number;
  r: number;
  vx: number;
  phase: number;
  streak: boolean;
  depth: number;
}

interface BurstParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  life: number;
}

const singleBoltPath = 'M13.6 2.8 5.2 12.2c-.6.7-.1 1.8.8 1.8h4.2l-1 6.1c-.2 1 .9 1.5 1.6.8l8-9.5c.6-.7.1-1.8-.8-1.8h-4.1l1.3-6c.2-1-.9-1.5-1.6-.8Z';

function SpeedBoltIcon({ ultrafast }: { ultrafast: boolean }) {
  return (
    <svg className="zeus-energy-bolt-icon" width={ultrafast ? 13 : 12} height={ultrafast ? 13 : 12} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      {ultrafast ? (
        <>
          <path d="M12.2 2.8 4.4 11.8c-.5.6-.1 1.6.7 1.6h3.8l-.9 5.5c-.2.9.8 1.4 1.4.7l7.3-8.6c.5-.6.1-1.6-.7-1.6h-3.7l1.2-5.4c.2-.9-.8-1.4-1.3-.8Z" />
          <path opacity="0.68" d="M18.6 4.4 12.8 11.2c-.3.4 0 1 .5 1h2.5l-.6 3.8c-.1.6.6 1 1 .5l5.4-6.4c.3-.4 0-1-.5-1h-2.4l.8-3.8c.1-.6-.6-1-.9-.5Z" />
        </>
      ) : (
        <path d={singleBoltPath} />
      )}
    </svg>
  );
}

/** 统一中英文推理强度短标签，供滑块标题与底部触发器胶囊共用。 */
export function formatReasoningEffortLabel(effort: string, language: SessionUiLanguage): string {
  const key = effort.trim().toLowerCase();
  const zh = language === 'zh-CN';
  if (key === 'none' || key === 'off') return zh ? '关闭' : 'Off';
  if (key === 'minimal') return zh ? '极低' : 'Minimal';
  if (key === 'low') return zh ? '轻度' : 'Low';
  if (key === 'medium') return zh ? '中' : 'Medium';
  if (key === 'high') return zh ? '高' : 'High';
  if (key === 'xhigh' || key === 'max') return zh ? '极高' : 'Max';
  if (key === 'ultra') return 'Ultra';
  return effort;
}

function resolveEnergyMetrics(
  model: CodexTaskPushModelCapability | null | undefined,
  effort: string,
  serviceTier: NativeServiceTierSelection,
  language: SessionUiLanguage,
) {
  const efforts = model?.supportedReasoningEfforts ?? [];
  const speedOptions = serviceTierOptions(model, language);
  const isAccelerated = (option: (typeof speedOptions)[number]) => option !== speedOptions[0] && option.value !== 'flex';
  const hasSpeedSwitch = Boolean(model && model.available !== false && speedOptions.some(isAccelerated));
  const activeSpeedValue = serviceTierPickerValue(serviceTier, model);
  const isUltrafast = hasSpeedSwitch && activeSpeedValue === 'ultrafast';
  const isFast = hasSpeedSwitch && !isUltrafast && activeSpeedValue !== speedOptions[0]?.value && activeSpeedValue !== 'flex';
  const speedBoost: 0 | 1 | 2 = isUltrafast ? 2 : isFast ? 1 : 0;

  const effortIndex = Math.max(0, efforts.indexOf(effort));
  const effortRatio = efforts.length <= 1 ? (efforts.length === 1 ? 1 : 0) : effortIndex / (efforts.length - 1);
  const mode: EnergyMode =
    speedBoost === 2 || (efforts.length > 1 && effortRatio >= 0.99)
      ? 'ultra'
      : speedBoost === 1 || (efforts.length > 1 && effortRatio >= 0.6)
        ? 'fast'
        : 'calm';

  return { efforts, effortIndex, effortRatio, speedOptions, hasSpeedSwitch, activeSpeedValue, isUltrafast, isFast, speedBoost, mode };
}

/** 底部模型触发器尾部紧凑状态：加速闪电 + 当前推理档位胶囊。 */
export function ComposerModelTriggerMeta(props: {
  language: SessionUiLanguage;
  model: CodexTaskPushModelCapability | null | undefined;
  effort: string;
  serviceTier: NativeServiceTierSelection;
}) {
  const { efforts, isUltrafast, isFast, mode } = resolveEnergyMetrics(props.model, props.effort, props.serviceTier, props.language);
  const showEffort = efforts.length > 0 && Boolean(props.effort);
  if (!isUltrafast && !isFast && !showEffort) return null;
  const effortText = formatReasoningEffortLabel(props.effort, props.language);
  return (
    <>
      {isUltrafast || isFast ? (
        <span className="zeus-trigger-speed-icon" data-speed={isUltrafast ? 'ultrafast' : 'fast'} aria-hidden="true">
          <SpeedBoltIcon ultrafast={isUltrafast} />
        </span>
      ) : null}
      {showEffort ? (
        <span className="zeus-trigger-effort-pill" data-energy={mode}>
          {effortText}
        </span>
      ) : null}
    </>
  );
}

/** 风格 A：Codex 电光蓝紫星尘流体滑轨 + Fast/Ultrafast 速度融合面板，拖动不关闭浮层。 */
export function ComposerModelEnergyDeck(props: {
  language: SessionUiLanguage;
  model: CodexTaskPushModelCapability | null | undefined;
  effort: string;
  serviceTier: NativeServiceTierSelection;
  disabled?: boolean;
  onEffortChange: (effort: string) => void | Promise<void>;
  onServiceTierChange: (selection: NativeServiceTierSelection) => void | Promise<void>;
}) {
  const document = useWindowDocument();
  const win = document.defaultView!;
  const zh = props.language === 'zh-CN';
  const [draggingEffort, setDraggingEffort] = useState<string | null>(null);
  const activeEffort = draggingEffort ?? props.effort;

  const { efforts, effortIndex, effortRatio, speedOptions, hasSpeedSwitch, activeSpeedValue, speedBoost, mode } = useMemo(
    () => resolveEnergyMetrics(props.model, activeEffort, props.serviceTier, props.language),
    [activeEffort, props.language, props.model, props.serviceTier],
  );

  const hasEffort = efforts.length > 0;
  const sliderRef = useRef<HTMLDivElement | null>(null);
  const maskRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);

  /** Canvas 动画运行态保留在 ref 中，拖动和切档无需重建渲染循环。 */
  const engineRef = useRef({
    ratio: effortRatio,
    targetRatio: effortRatio,
    energy: effortRatio,
    targetEnergy: effortRatio,
    speedBoost,
    dragging: false,
    time: 0,
    particles: [] as EnergyParticle[],
    bursts: [] as BurstParticle[],
  });

  const drawStaticRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine.dragging) engine.targetRatio = effortRatio;
    engine.targetEnergy = effortRatio;
    engine.speedBoost = speedBoost;
    drawStaticRef.current?.();
  }, [effortRatio, speedBoost]);

  const spawnBurst = (normX: number, count: number) => {
    const bursts = engineRef.current.bursts;
    for (let index = 0; index < count; index += 1) {
      bursts.push({
        x: normX,
        y: 0.22 + Math.random() * 0.56,
        vx: (Math.random() - 0.68) * 0.55,
        vy: (Math.random() - 0.5) * 0.9,
        r: 1 + Math.random() * 1.8,
        life: 1,
      });
    }
    if (bursts.length > 48) bursts.splice(0, bursts.length - 48);
  };

  useEffect(() => {
    if (!hasEffort) return undefined;
    const canvas = canvasRef.current;
    const slider = sliderRef.current;
    const mask = maskRef.current;
    const thumb = thumbRef.current;
    if (!canvas || !slider || !mask || !thumb) return undefined;
    const context = canvas.getContext('2d');
    if (!context) return undefined;

    const engine = engineRef.current;
    if (engine.particles.length === 0) {
      engine.particles = Array.from({ length: 54 }, () => ({
        x: Math.random(),
        y: Math.random(),
        r: 0.7 + Math.random() * 1.9,
        vx: 0.06 + Math.random() * 0.22,
        phase: Math.random() * Math.PI * 2,
        streak: Math.random() > 0.68,
        depth: 0.4 + Math.random() * 0.6,
      }));
    }

    const reducedMotion = win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let frameId: number | null = null;

    const drawFrame = (animate: boolean) => {
      const totalWidth = slider.clientWidth - 4;
      const totalHeight = 26;
      if (totalWidth <= 0) return;

      const lerp = animate ? (engine.dragging ? 0.48 : 0.22) : 1;
      engine.ratio += (engine.targetRatio - engine.ratio) * lerp;
      engine.energy += (engine.targetEnergy - engine.energy) * (animate ? 0.14 : 1);

      const fillWidth = Math.max(26, 26 + (totalWidth - 26) * engine.ratio);
      const thumbX = 15 + (totalWidth - 26) * engine.ratio;
      mask.style.width = `${fillWidth.toFixed(1)}px`;
      thumb.style.left = `${thumbX.toFixed(1)}px`;

      const dpr = Math.min(win.devicePixelRatio || 1, 2);
      const pixelWidth = Math.round(totalWidth * dpr);
      const pixelHeight = Math.round(totalHeight * dpr);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      canvas.style.width = `${totalWidth}px`;
      canvas.style.height = `${totalHeight}px`;

      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, totalWidth, totalHeight);

      const dt = 0.016;
      const velocityMultiplier = 0.45 + engine.energy * 1.15 + engine.speedBoost * 1.15;
      if (animate) engine.time += dt * velocityMultiplier;

      const wave = animate ? Math.sin(engine.time * 0.85) * 0.12 : 0;
      const gradient = context.createLinearGradient(0, 0, fillWidth, 0);
      if (engine.speedBoost === 2 || engine.energy > 0.85) {
        gradient.addColorStop(0, '#2563eb');
        gradient.addColorStop(Math.max(0.2, 0.36 + wave), '#4f46e5');
        gradient.addColorStop(Math.min(0.82, 0.68 + wave), '#7c3aed');
        gradient.addColorStop(1, '#a855f7');
      } else if (engine.speedBoost === 1) {
        gradient.addColorStop(0, '#1d4ed8');
        gradient.addColorStop(0.5 + wave, '#0ea5e9');
        gradient.addColorStop(1, '#38bdf8');
      } else if (engine.energy > 0.5) {
        gradient.addColorStop(0, '#1d4ed8');
        gradient.addColorStop(0.55 + wave, '#2563eb');
        gradient.addColorStop(1, '#60a5fa');
      } else {
        gradient.addColorStop(0, '#2563eb');
        gradient.addColorStop(1, '#38bdf8');
      }
      context.fillStyle = gradient;
      context.fillRect(0, 0, fillWidth, totalHeight);

      if (animate) {
        const sweepX = ((engine.time * 95) % (fillWidth + 180)) - 90;
        const sweep = context.createLinearGradient(sweepX - 70, 0, sweepX + 70, 0);
        const sweepAlpha = 0.14 + engine.energy * 0.18 + engine.speedBoost * 0.12;
        sweep.addColorStop(0, 'rgba(255,255,255,0)');
        sweep.addColorStop(0.5, `rgba(255,255,255,${sweepAlpha.toFixed(2)})`);
        sweep.addColorStop(1, 'rgba(255,255,255,0)');
        context.fillStyle = sweep;
        context.fillRect(0, 0, fillWidth, totalHeight);

        const particleBaseAlpha = Math.max(0.18, engine.energy * 0.65 + engine.speedBoost * 0.38);
        for (const particle of engine.particles) {
          particle.x += particle.vx * dt * velocityMultiplier * (engine.speedBoost >= 1 ? 1.5 : 0.75);
          if (particle.x > 1.04) {
            particle.x = -0.04;
            particle.y = 0.12 + Math.random() * 0.76;
          }
          const px = particle.x * fillWidth;
          const py = (particle.y + Math.sin(engine.time * 2.2 + particle.phase) * 0.08) * totalHeight;
          const twinkle = 0.45 + 0.55 * Math.sin(engine.time * 3.8 + particle.phase);
          const alpha = Math.min(1, particleBaseAlpha * twinkle * particle.depth);

          if (particle.streak && (engine.speedBoost >= 1 || engine.energy > 0.72)) {
            const length = (6 + particle.r * 5) * (1 + engine.speedBoost * 0.75);
            const streakGradient = context.createLinearGradient(px - length, py, px, py);
            streakGradient.addColorStop(0, 'rgba(255,255,255,0)');
            streakGradient.addColorStop(1, `rgba(255,255,255,${(alpha * 0.85).toFixed(2)})`);
            context.strokeStyle = streakGradient;
            context.lineWidth = particle.r * 0.75;
            context.lineCap = 'round';
            context.beginPath();
            context.moveTo(px - length, py);
            context.lineTo(px, py);
            context.stroke();
          } else {
            context.fillStyle = `rgba(255,255,255,${alpha.toFixed(2)})`;
            context.beginPath();
            context.arc(px, py, particle.r * (0.7 + engine.energy * 0.35), 0, Math.PI * 2);
            context.fill();
          }
        }

        for (let index = engine.bursts.length - 1; index >= 0; index -= 1) {
          const burst = engine.bursts[index]!;
          burst.x += burst.vx * dt;
          burst.y += burst.vy * dt;
          burst.life -= dt * 2.1;
          if (burst.life <= 0) {
            engine.bursts.splice(index, 1);
            continue;
          }
          context.fillStyle = `rgba(255,255,255,${(burst.life * 0.95).toFixed(2)})`;
          context.beginPath();
          context.arc(burst.x * totalWidth, burst.y * totalHeight, burst.r * burst.life, 0, Math.PI * 2);
          context.fill();
        }
      }

      const gloss = context.createLinearGradient(0, 0, 0, totalHeight * 0.55);
      gloss.addColorStop(0, 'rgba(255,255,255,0.34)');
      gloss.addColorStop(1, 'rgba(255,255,255,0)');
      context.fillStyle = gloss;
      context.fillRect(0, 0, fillWidth, totalHeight * 0.55);
    };

    if (reducedMotion) {
      const redraw = () => drawFrame(false);
      drawStaticRef.current = redraw;
      redraw();
      const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(redraw);
      observer?.observe(slider);
      return () => {
        observer?.disconnect();
        drawStaticRef.current = null;
      };
    }

    drawStaticRef.current = null;
    const tick = () => {
      drawFrame(true);
      frameId = win.requestAnimationFrame(tick);
    };
    tick();
    return () => {
      if (frameId !== null) win.cancelAnimationFrame(frameId);
    };
  }, [hasEffort, win]);

  if (!hasEffort && !hasSpeedSwitch) return null;

  const maxIndex = Math.max(1, efforts.length - 1);
  const activeSpeedLabel = speedOptions.find((option) => option.value === activeSpeedValue)?.label ?? '';
  const headingValue = hasEffort ? formatReasoningEffortLabel(activeEffort, props.language) : activeSpeedLabel;

  const pointerToStep = (clientX: number) => {
    const slider = sliderRef.current;
    if (!slider) return { raw: effortRatio, index: effortIndex };
    const rect = slider.getBoundingClientRect();
    const usable = Math.max(1, rect.width - 28);
    const raw = Math.max(0, Math.min(1, (clientX - rect.left - 14) / usable));
    return { raw, index: Math.round(raw * maxIndex) };
  };

  const handleSliderPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (props.disabled || !hasEffort) return;
    event.preventDefault();
    const slider = event.currentTarget;
    slider.setPointerCapture(event.pointerId);
    const engine = engineRef.current;
    engine.dragging = true;
    let lastIndex = effortIndex;

    const updateFromClientX = (clientX: number) => {
      const { raw, index } = pointerToStep(clientX);
      const nextEffort = efforts[index] ?? activeEffort;
      engine.targetRatio = raw;
      engine.targetEnergy = efforts.length <= 1 ? 1 : index / maxIndex;
      if (index !== lastIndex) {
        spawnBurst(raw, 10);
        lastIndex = index;
      } else if (Math.random() < 0.32) {
        spawnBurst(raw, 2);
      }
      setDraggingEffort(nextEffort);
      return index;
    };

    let currentIndex = updateFromClientX(event.clientX);

    const onMove = (moveEvent: PointerEvent) => {
      currentIndex = updateFromClientX(moveEvent.clientX);
    };

    const finishDrag = () => {
      engine.dragging = false;
      slider.removeEventListener('pointermove', onMove);
      slider.removeEventListener('pointerup', finishDrag);
      slider.removeEventListener('pointercancel', finishDrag);
      const picked = efforts[currentIndex];
      const snappedRatio = efforts.length <= 1 ? 1 : currentIndex / maxIndex;
      engine.targetRatio = snappedRatio;
      engine.targetEnergy = snappedRatio;
      spawnBurst(snappedRatio, 12);
      setDraggingEffort(null);
      if (picked && picked !== props.effort) void props.onEffortChange(picked);
    };

    slider.addEventListener('pointermove', onMove);
    slider.addEventListener('pointerup', finishDrag);
    slider.addEventListener('pointercancel', finishDrag);
  };

  const handleSliderKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (props.disabled || !hasEffort) return;
    let nextIndex = effortIndex;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') nextIndex = Math.min(maxIndex, effortIndex + 1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') nextIndex = Math.max(0, effortIndex - 1);
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = maxIndex;
    else return;
    event.preventDefault();
    event.stopPropagation();
    const picked = efforts[nextIndex];
    if (picked && picked !== props.effort) {
      spawnBurst(efforts.length <= 1 ? 1 : nextIndex / maxIndex, 10);
      void props.onEffortChange(picked);
    }
  };

  return (
    <span className="zeus-energy-deck" data-energy={mode} data-disabled={props.disabled || undefined}>
      <span className="zeus-energy-top">
        {hasSpeedSwitch ? (
          <span className="zeus-speed-switch" role="group" aria-label={zh ? '速度模式' : 'Speed mode'}>
            {speedOptions.map((option) => {
              const selected = option.value === activeSpeedValue;
              const isOptionUltrafast = option.value === 'ultrafast';
              const isOptionFast = !isOptionUltrafast && option !== speedOptions[0] && option.value !== 'flex';
              return (
                <Button
                  unstyled
                  key={option.value}
                  type="button"
                  className="zeus-speed-btn"
                  data-speed={isOptionUltrafast ? 'ultrafast' : isOptionFast ? 'fast' : 'standard'}
                  aria-pressed={selected}
                  disabled={props.disabled}
                  data-icon-tooltip={option.description}
                  onClick={() => {
                    if (selected) return;
                    spawnBurst(engineRef.current.ratio, 14);
                    void props.onServiceTierChange(selectionFromEffectiveServiceTier(option.value));
                  }}
                >
                  {isOptionUltrafast || isOptionFast ? <SpeedBoltIcon ultrafast={isOptionUltrafast} /> : null}
                  {option.label}
                </Button>
              );
            })}
          </span>
        ) : (
          <span className="zeus-energy-caption">{zh ? '推理强度' : 'Reasoning effort'}</span>
        )}
        <span className="zeus-energy-label">{headingValue}</span>
      </span>
      {hasEffort ? (
        <div
          ref={sliderRef}
          className={`zeus-energy-slider${draggingEffort !== null ? ' is-dragging' : ''}`}
          role="slider"
          tabIndex={props.disabled ? -1 : 0}
          aria-label={zh ? '推理强度' : 'Reasoning effort'}
          aria-disabled={props.disabled || undefined}
          aria-valuemin={0}
          aria-valuemax={maxIndex}
          aria-valuenow={effortIndex}
          aria-valuetext={headingValue}
          onPointerDown={handleSliderPointerDown}
          onKeyDown={handleSliderKeyDown}
        >
          <span className="zeus-energy-dots" aria-hidden="true">
            {efforts.map((item) => (
              <span className="zeus-energy-dot" key={item} />
            ))}
          </span>
          <div ref={maskRef} className="zeus-energy-canvas-mask" aria-hidden="true">
            <canvas ref={canvasRef} className="zeus-energy-canvas" />
          </div>
          <div ref={thumbRef} className="zeus-energy-thumb" aria-hidden="true" />
        </div>
      ) : null}
    </span>
  );
}
