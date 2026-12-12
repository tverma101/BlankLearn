import { useEffect, useState } from 'react';
import { getChatImage } from '../ai/chatImages';
import type { ChatImageRef } from '../ai/chat';

/**
 * A stored chat picture by id. The blob URL is created on mount and revoked
 * on unmount, so an unmounted (windowed-out) row holds no image memory.
 */
export default function ChatImageThumb({
  image,
  className = 'chat-img'
}: {
  image: Pick<ChatImageRef, 'id' | 'name'>;
  className?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let revoke: string | null = null;
    let live = true;
    setMissing(false);
    void getChatImage(image.id)
      .then((stored) => {
        if (!stored) {
          if (live) setMissing(true);
          return;
        }
        revoke = URL.createObjectURL(stored.blob);
        if (live) setUrl(revoke);
      })
      .catch(() => {
        if (live) setMissing(true);
      });
    return () => {
      live = false;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [image.id]);
  if (missing) return <span className="media-missing">[image unavailable]</span>;
  return url ? <img className={className} src={url} alt={image.name} /> : <span className="media-missing" aria-hidden="true" />;
}
