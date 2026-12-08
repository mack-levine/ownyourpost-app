// One photo or video, shown the same way everywhere: a picture, or a muted video that shows its first
// frame and plays when pressed. No hooks, so server pages and the composer can both use it.
export const isVideo = (mime: string | null | undefined) => !!mime && mime.startsWith('video/');

export function MediaView({ src, video, alt, controls, className }: {
  src: string; video?: boolean; alt: string; controls?: boolean; className?: string;
}) {
  if (!video) return <img src={src} alt={alt} loading="lazy" className={className} />;
  return (
    <video
      // #t=0.1 asks the browser for a frame just after the start, so the video has a picture before it plays.
      src={`${src}#t=0.1`} aria-label={alt} title={alt} className={className}
      preload="metadata" muted playsInline controls={controls}
    />
  );
}
