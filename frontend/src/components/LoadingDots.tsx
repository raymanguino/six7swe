/**
 * Three bouncing dots: the chat's typing indicator, also shown after the fit check's stage label.
 * `bg-current` follows the surrounding text colour; pass `className` on the dots to override it.
 */
export default function LoadingDots({
  dotClassName = 'w-2 h-2',
  className = '',
}: {
  /** Size and colour of each dot. Defaults to the chat's 0.5rem dots in the text colour. */
  dotClassName?: string;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center space-x-1 ${className}`} aria-hidden="true">
      {[0, 0.1, 0.2].map((delay) => (
        <span
          key={delay}
          className={`${dotClassName} bg-current rounded-full animate-bounce`}
          style={delay ? { animationDelay: `${delay}s` } : undefined}
        />
      ))}
    </span>
  );
}
