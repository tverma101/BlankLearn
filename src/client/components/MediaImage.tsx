import { mediaDataUrl, parseMediaReference, type MediaReference } from '../media';

/** A locally stored card image. Occlusion references hide one normalized rectangle. */
export default function MediaImage({ media, alt = '' }: { media: MediaReference; alt?: string }) {
  const url = mediaDataUrl(media.id);
  if (!url) return <span className="media-missing">[missing image]</span>;
  return (
    <span className="media-frame">
      <img className="media-img" src={url} alt={alt} />
      {media.box && (
        <span
          className="media-occlusion"
          aria-hidden="true"
          style={{
            left: `${media.box.x * 100}%`,
            top: `${media.box.y * 100}%`,
            width: `${media.box.w * 100}%`,
            height: `${media.box.h * 100}%`
          }}
        />
      )}
    </span>
  );
}

/** Render a Markdown image reference when it names a local image; otherwise null. */
export function LocalMarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const media = parseMediaReference(src);
  return media ? <MediaImage media={media} alt={alt} /> : null;
}
