import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { createPortal } from "react-dom";
import { takePreparedVideo } from "../../lib/tapPreparedVideo";

type VideoProps = ComponentPropsWithoutRef<"video">;

type Props = Pick<
  VideoProps,
  | "autoPlay"
  | "crossOrigin"
  | "onPointerDown"
  | "onPointerCancel"
  | "onTouchStart"
  | "onTouchCancel"
  | "onClick"
  | "onDoubleClick"
  | "onError"
  | "children"
> & { videoRef: (video: HTMLVideoElement | null) => void };

const EVENTS = {
  pointerdown: "onPointerDown",
  pointercancel: "onPointerCancel",
  touchstart: "onTouchStart",
  touchcancel: "onTouchCancel",
  click: "onClick",
  dblclick: "onDoubleClick",
  error: "onError",
} as const;

/** The player's picture. It normally renders its own video element. On iPhone
 * and iPad it uses one that an earlier tap unlocked, so the film can start by
 * itself however long the source took. */
export function PlayerStage(props: Props) {
  const [prepared] = useState(takePreparedVideo);
  return prepared == null
    ? <OwnVideo {...props} />
    : <PreparedVideo {...props} video={prepared} />;
}

function OwnVideo({ videoRef, children, ...video }: Props) {
  return (
    <div className="player-stage">
      <video ref={videoRef} className="player-video" playsInline x-webkit-airplay="allow" {...video}>
        {children}
      </video>
    </div>
  );
}

function PreparedVideo({ video, videoRef, children, ...props }: Props & { video: HTMLVideoElement }) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const latest = useRef(props);

  // This layout effect runs before the player's own, which then finds the same
  // element, attributes and listeners that a rendered one would have.
  useLayoutEffect(() => {
    latest.current = props;
    video.autoplay = props.autoPlay === true;
    if (video.crossOrigin !== (props.crossOrigin || null)) video.crossOrigin = props.crossOrigin || null;
  });

  useLayoutEffect(() => {
    videoRef(video);
    return () => videoRef(null);
  }, [video, videoRef]);

  useLayoutEffect(() => {
    video.className = "player-video";
    video.setAttribute("x-webkit-airplay", "allow");
    const forward = (event: Event) => {
      const handler = latest.current[EVENTS[event.type as keyof typeof EVENTS]] as
        | ((event: Event) => void)
        | undefined;
      handler?.(event);
    };
    for (const type of Object.keys(EVENTS)) video.addEventListener(type, forward, { passive: true });
    stageRef.current?.append(video);
    return () => {
      for (const type of Object.keys(EVENTS)) video.removeEventListener(type, forward);
      video.remove();
    };
  }, [video]);

  return (
    <div className="player-stage" ref={stageRef}>
      {createPortal(children, video)}
    </div>
  );
}
