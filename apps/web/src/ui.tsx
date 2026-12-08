export function Gamepad({ className = '' }: { className?: string }) {
  return <svg className={className} viewBox="0 0 80 64" fill="none" aria-hidden="true">
    <path d="M23 17h34c7 0 11 6 13 14l4 17c2 9-7 13-13 7L50 45H30L19 55C13 61 4 57 6 48l4-17c2-8 6-14 13-14Z" stroke="currentColor" strokeWidth="3" />
    <path d="M21 32h14m-7-7v14M34 17l3-9h9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    <circle cx="54" cy="28" r="3" fill="currentColor" /><circle cx="62" cy="36" r="3" fill="currentColor" />
  </svg>;
}

export function CreationSteps({ current, compact = false }: { current?: number; compact?: boolean }) {
  const steps = [
    ['描述玩法', '写下创意，附上喜欢的素材'],
    ['试玩调整', '边玩边改，找到喜欢的手感'],
    ['发布分享', '确认版本，让大家玩到作品'],
  ];
  return <ol className={`creation-steps${compact ? ' compact' : ''}`} aria-label="创作流程">
    {steps.map(([title, description], index) => <li key={title} aria-current={current === index ? 'step' : undefined}
      data-complete={current !== undefined && index < current || undefined}>
      <span className="step-number" aria-hidden="true">{current !== undefined && index < current ? '✓' : index + 1}</span>
      <div><strong>{title}</strong><p>{description}</p></div>
    </li>)}
  </ol>;
}
