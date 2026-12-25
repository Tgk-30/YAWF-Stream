// Ambient looping background video (AI-generated, on-brand aurora-glass loops).
//
// Used behind onboarding / gate screens and empty states to add motion without
// distraction. Muted + looped + decorative (aria-hidden); fails gracefully - 
// if the file is missing or the browser blocks autoplay, the dark background
// underneath is unchanged, so nothing depends on it.

import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "../lib/reducedMotion";
import "./AmbientVideo.css";

export type AmbientVideoName = "aurora" | "cinema" | "secure";

interface Props {
  name: AmbientVideoName;
  /** 0..1 - how visible the loop is over the background (default subtle). */
  opacity?: number;
  className?: string;
}

export function AmbientVideo({ name, opacity = 0.35, className }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const reducedMotion = prefersReducedMotion();
  const file = `/videos/${name}.mp4`;
  const [copy, setCopy] = useState<{ file: string; url: string } | null>(null);
  useEffect(() => () => { if (copy != null) URL.revokeObjectURL(copy.url); }, [copy]);

  // The Linux app's video part can't read the address of the app's own pages.
  // The page can, so hand it the file itself, once a slow computer has had time
  // to draw the page.
  const playCopy = async () => {
    if (copy?.file === file) return;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    if (videoRef.current?.getAttribute("src") !== file) return;
    const response = await fetch(file);
    if (!response.ok) return;
    const data = await response.blob();
    if (videoRef.current != null) setCopy({ file, url: URL.createObjectURL(data) });
  };

  useEffect(() => {
    if (reducedMotion) return;
    let suspended = false;
    const syncPlayback = () => {
      const video = videoRef.current;
      if (video == null) return;
      if (document.hidden || suspended) {
        video.pause();
      } else {
        // Browsers return a promise; the optional chain also keeps lightweight
        // embedded/test media shims that return void from crashing the effect.
        void video.play()?.catch(() => {});
      }
    };
    const onVisibilityChange = () => syncPlayback();
    document.addEventListener("visibilitychange", onVisibilityChange);

    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            if (entry == null) return;
            suspended = entry.intersectionRatio === 0;
            syncPlayback();
          });
    if (observer != null && videoRef.current != null) observer.observe(videoRef.current);
    syncPlayback();

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      observer?.disconnect();
    };
  }, [reducedMotion]);

  if (reducedMotion) return null;

  return (
    <video
      ref={videoRef}
      className={`ambient-video${className ? ` ${className}` : ""}`}
      style={{ opacity }}
      src={copy?.file === file ? copy.url : file}
      onError={() => void playCopy().catch(() => {})}
      autoPlay
      loop
      muted
      playsInline
      preload="metadata"
      aria-hidden="true"
      tabIndex={-1}
    />
  );
}
