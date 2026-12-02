import { useEffect, useRef } from "react";
import { clampPanelSize } from "./panels";
export function ResizeHandle({
  label,
  axis,
  value,
  min,
  max,
  direction = 1,
  onChange,
  reset,
  className = "",
}: {
  label: string;
  axis: "x" | "y";
  value: number;
  min: number;
  max: () => number;
  direction?: 1 | -1;
  onChange: (value: number) => void;
  reset: number;
  className?: string;
}) {
  const drag = useRef<{ position: number; value: number } | undefined>(
    undefined,
  );
  const measuredSize = (handle: HTMLDivElement) => {
    const panel =
      axis === "y"
        ? handle.parentElement
        : direction === 1
          ? handle.previousElementSibling
          : handle.nextElementSibling;
    const box = panel?.getBoundingClientRect();
    return box ? (axis === "x" ? box.width : box.height) : value;
  };
  const stop = () => {
    drag.current = undefined;
    delete document.documentElement.dataset.resizing;
  };
  useEffect(() => stop, []);
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-valuemin={min}
      aria-valuemax={Math.max(min, max())}
      aria-valuenow={clampPanelSize(value, min, max())}
      tabIndex={0}
      title="Drag to resize · Arrow keys to adjust · Double-click to reset"
      className={`resize-handle ${axis === "x" ? "vertical" : "horizontal"} ${className}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          position: axis === "x" ? event.clientX : event.clientY,
          value: clampPanelSize(measuredSize(event.currentTarget), min, max()),
        };
        document.documentElement.dataset.resizing = axis;
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        const delta =
          (axis === "x" ? event.clientX : event.clientY) -
          drag.current.position;
        onChange(
          clampPanelSize(drag.current.value + delta * direction, min, max()),
        );
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onDoubleClick={() => onChange(clampPanelSize(reset, min, max()))}
      onKeyDown={(event) => {
        const negative = axis === "x" ? "ArrowLeft" : "ArrowUp";
        const positive = axis === "x" ? "ArrowRight" : "ArrowDown";
        if (![negative, positive, "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next =
          event.key === "Home"
            ? min
            : event.key === "End"
              ? max()
              : measuredSize(event.currentTarget) +
                (event.key === positive ? 1 : -1) *
                  direction *
                  (event.shiftKey ? 40 : 10);
        onChange(clampPanelSize(next, min, max()));
      }}
    >
      <span />
    </div>
  );
}
