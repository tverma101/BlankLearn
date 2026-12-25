import { useEffect, useRef, useState } from 'react';
import { mediaDataUrl } from '../media';

/** A stored picture, small, dragged with the row it is in and never on its own. It is only opened once it nears the screen, so a folder of hundreds lists at once. */
export default function PhotoThumb({ id }: { id: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const show = () => setUrl(mediaDataUrl(id));
    if (typeof IntersectionObserver === 'undefined' || !box.current) return show();
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        watch.disconnect();
        show();
      },
      { rootMargin: '300px' }
    );
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [id]);
  return (
    <span ref={box} className="photo-thumb">
      {url && <img src={url} alt="" decoding="async" draggable={false} />}
    </span>
  );
}
