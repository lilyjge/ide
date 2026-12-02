export function LoadingText({ children }: { children: string }) {
  const label = children.replace(/(?:…|\.{3})$/, "");
  return (
    <span className="loading-text" aria-label={`${label}…`}>
      <span aria-hidden="true">
        {label}
        <span className="loading-dots">
          <i>.</i>
          <i>.</i>
          <i>.</i>
        </span>
      </span>
    </span>
  );
}
