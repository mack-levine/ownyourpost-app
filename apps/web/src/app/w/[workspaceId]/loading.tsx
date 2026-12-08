// Shown while a business page loads, so a slow connection gets a sign of life instead of a frozen screen.
export default function Loading() {
  return (
    <div role="status" aria-label="Loading" className="stack">
      <div className="skeleton" />
      <div className="skeleton" />
      <div className="skeleton" />
    </div>
  );
}
