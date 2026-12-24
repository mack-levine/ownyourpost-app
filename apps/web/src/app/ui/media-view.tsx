import { Icon } from './icons';

// One photo or video, shown the same way everywhere: a picture, a video that plays when pressed, or a dark tile
// with a play mark where a video is only a preview. A stored video is never downloaded until someone presses play.
// No hooks, so server pages and the composer can both use it.
export const isVideo = (mime: string | null | undefined) => !!mime && mime.startsWith('video/');

/** The file's own name: the last part of its storage key. */
export const fileName = (key: string) => key.split('/').pop() ?? '';

export function MediaView({ src, video, alt, controls, className, name }: {
  src: string; video?: boolean; alt: string; controls?: boolean; className?: string; name?: string;
}) {
  if (!video) return <img src={src} alt={alt} loading="lazy" className={className} />;
  if (src.startsWith('blob:')) {
    return (
      <video
        // Just picked on this device, so nothing is downloaded. #t=0.1 asks the browser for a frame just after
        // the start, so the video has a picture before it plays.
        src={`${src}#t=0.1`} aria-label={alt} title={alt} className={className}
        preload="metadata" muted playsInline controls={controls}
      />
    );
  }
  if (controls) return <video src={src} aria-label={alt} title={alt} className={className} preload="none" muted playsInline controls />;
  return (
    <span
      className={className ? `video-tile ${className}` : 'video-tile'} title={alt || name}
      {...(alt ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': true })}
    >
      <Icon name="play" size={16} />
      {name && <span className="name">{name}</span>}
    </span>
  );
}
