import { useEffect, useRef, useState } from 'react';
import type { ZeusBrowserComment } from '@zeus/shared';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { PreviewImage } from '../code/FilePreview.js';
import { Button } from '../ui/Button.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import { MotionPresence } from '../ui/MotionPresence.js';
import { ResourceLoading } from '../ui/ResourceLoading.js';

/** 草稿、排队消息和历史消息共用评论文字与截图预览。 */
export function BrowserCommentPreview(props: { comments: ZeusBrowserComment[]; zh: boolean }) {
  return (
    <section className="session-browser-comment-previews" aria-label={props.zh ? '网页批注' : 'Browser comments'}>
      {props.comments.map((comment) => {
        const title = comment.anchor.pageTitle || comment.anchor.pageUrl;
        const quote = comment.anchor.textRange?.text || comment.anchor.immediateText || comment.anchor.accessibleName || comment.anchor.nearbyText;
        return (
          <article className="session-browser-comment-entry" key={comment.id}>
            <span className="session-browser-comment-title">{title}</span>
            {quote ? <blockquote>{quote}</blockquote> : null}
            {comment.designChanges.map((change, index) => (
              <p key={index} className="session-browser-comment-change">
                {change.property || change.kind}: {change.previous} → {change.next}
              </p>
            ))}
            {comment.screenshotPath ? <BrowserCommentScreenshot key={comment.screenshotPath} path={comment.screenshotPath} title={title} zh={props.zh} /> : null}
            <p className="session-browser-comment-body">{comment.body}</p>
          </article>
        );
      })}
    </section>
  );
}

/** 截图接近可见区域后才从批注目录读取，放大沿用同一张图。 */
function BrowserCommentScreenshot(props: { path: string; title: string; zh: boolean }) {
  const container = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!container.current) return;
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!active || !entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void (window.zeus?.getBrowserCommentPreview?.(props.path) ?? Promise.resolve(null))
          .then((preview) => {
            if (active) setUrl(preview?.previewUrl ?? '');
          })
          .catch(() => {
            if (active) setUrl('');
          });
      },
      { rootMargin: '240px' },
    );
    observer.observe(container.current);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [props.path]);

  const label = props.zh ? '批注截图' : 'Comment screenshot';
  return (
    <div className="session-browser-comment-screenshot" ref={container}>
      {url ? (
        <Button
          unstyled
          type="button"
          className="session-browser-comment-thumbnail"
          aria-haspopup="dialog"
          aria-label={props.zh ? `放大批注截图：${props.title}` : `Enlarge comment screenshot: ${props.title}`}
          onClick={() => setExpanded(true)}
        >
          <img src={url} alt={label} decoding="async" onError={() => setUrl('')} />
        </Button>
      ) : url === null ? (
        <ResourceLoading label={props.zh ? '正在加载截图' : 'Loading screenshot'} />
      ) : (
        <span role="status">{props.zh ? '截图不可用' : 'Screenshot unavailable'}</span>
      )}
      <MotionPresence>
        {expanded && url ? (
          <ModalPortal rootClassName="file-preview-portal" role="dialog" aria-label={label} onDismiss={() => setExpanded(false)}>
            <section className="file-preview-dialog" data-modal-surface="dialog">
              <div className="file-preview file-preview-simple-image">
                <header className="file-preview-dialog-header">
                  <strong>{props.title}</strong>
                  <Button unstyled type="button" className="file-preview-close" aria-label={props.zh ? '关闭' : 'Close'} onClick={() => setExpanded(false)}>
                    <X size={18} aria-hidden="true" />
                  </Button>
                </header>
                <PreviewImage url={url} name={props.title || label} zh={props.zh} compact />
              </div>
            </section>
          </ModalPortal>
        ) : null}
      </MotionPresence>
    </div>
  );
}
