import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { PlayAccess } from '@arcadeforge/contracts';
import { api, ApiError, post, problem } from './api.js';
import type { Game, User } from './api.js';
import { Scene } from './scene.js';
import { CreateWorkspace } from './create.js';
import { CreationSteps, Gamepad } from './ui.js';
import './style.css';

interface Account { user: User | null | undefined; setUser: (user: User | null) => void }
const AccountContext = createContext<Account>({ user: undefined, setUser: () => undefined });

function Brand() {
  return <Link to="/" className="brand" aria-label="ArcadeForge 首页" translate="no"><span className="brand-mark" aria-hidden="true">✦</span><span>Arcade<span className="brand-end">Forge</span></span></Link>;
}

function Header() {
  const { user, setUser } = useContext(AccountContext);
  const navigate = useNavigate();
  const [error, setError] = useState('');
  async function signOut() {
    try { await post('/auth/logout'); setUser(null); navigate('/'); }
    catch (error) { setError(problem(error)); }
  }
  return <header className="site-header"><div className="nav shell"><Brand />
    <nav aria-label="主导航"><NavLink to="/" end>游戏大厅</NavLink><NavLink to="/create">创作台</NavLink></nav>
    <div className="nav-account">{user ? <><span className="account-name">{user.displayName}</span><button className="button subtle" onClick={() => void signOut()}>退出</button></>
      : <Link to="/auth" className="button subtle">登录</Link>}{error && <span role="alert" className="error-inline">{error}</span>}</div>
  </div></header>;
}

function Card({ game }: { game: Game }) {
  return <Link to={game.playUrl} className="game-card">
    <div className="card-cover">{game.coverUrl ? <img src={game.coverUrl} alt="" width="800" height="500" loading="lazy" /> : <Gamepad />}
      <span className="card-play" aria-hidden="true">▶ 立即试玩</span></div>
    <div className="card-body"><div className="card-title"><h3>{game.title}</h3></div>
      <p>{game.description}</p>
      <div className="card-meta"><span>{game.author}{game.publishedAt && ` · ${new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(new Date(game.publishedAt))}`}</span>
        <div className="tags">{game.tags.map(tag => <span key={tag}>{tag}</span>)}</div></div>
    </div>
  </Link>;
}

function Failure({ message, retry }: { message: string; retry: () => void }) {
  return <div className="notice" role="alert"><p>{message}</p><button className="button subtle" onClick={retry}>重试</button></div>;
}

function Home() {
  const [games, setGames] = useState<Game[]>();
  const [error, setError] = useState('');
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [failedOffset, setFailedOffset] = useState(0);
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async (offset: number) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError('');
    try {
      const response = await api<{ games: Game[]; nextOffset: number | null }>(`/games?offset=${offset}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setGames(previous => offset ? Array.from(new Map([...(previous ?? []), ...response.games].map(game => [game.id, game])).values()) : response.games);
      setNext(response.nextOffset);
    } catch (error) { if (!controller.signal.aborted) { setError(problem(error)); setFailedOffset(offset); } }
    finally { if (request.current === controller) { request.current = null; setLoading(false); } }
  }, []);
  useEffect(() => { void load(0); return () => { request.current?.abort(); request.current = null; }; }, [load]);
  const featured = games?.find(game => game.coverUrl);
  return <main id="main-content" tabIndex={-1} className="shell lobby">
    <section className="hero" aria-labelledby="home-title">
      <div className="hero-copy"><h1 id="home-title">下一局，<br />由你创造。</h1>
        <p>先玩一局，再让灵感上场。<br />把一句话变成自己的小游戏。</p>
        <div className="actions"><Link to="/create" className="button primary">开始创作</Link>
          <a href="#gallery-title" className="button subtle">逛逛游戏大厅</a></div>
        <span className="hero-note">试玩无需登录</span>
      </div>
      {featured ? <Link to={featured.playUrl} className="hero-feature" aria-label={`试玩${featured.title}`}>
        <div className="feature-screen"><img src={featured.coverUrl!} alt={`${featured.title}游戏画面`} width="800" height="500" fetchPriority="high" />
          <span className="feature-play" aria-hidden="true">▶</span></div>
        <div className="feature-caption"><div><span>现在开玩</span><h2>{featured.title}</h2></div><span className="button primary" aria-hidden="true">试玩游戏</span></div>
      </Link> : <div className="hero-placeholder" aria-hidden="true"><Gamepad /></div>}
    </section>
    <section className="gallery" aria-labelledby="gallery-title"><div className="section-heading"><div><h2 id="gallery-title" tabIndex={-1}>游戏大厅</h2><p>挑一款喜欢的，点开就能玩。</p></div></div>
      {error && <Failure message={error} retry={() => void load(failedOffset)} />}
      {!games && !error && <div className="games" role="status" aria-label="正在加载游戏"><div className="skeleton" /><div className="skeleton" /></div>}
      {games?.length === 0 && <div className="notice"><p>游戏大厅等候第一款作品。</p><Link to="/create" className="button primary">创作第一款游戏</Link></div>}
      {games && <div className="games">{games.map(game => <Card key={game.id} game={game} />)}</div>}
      {next !== null && <button className="button subtle more" disabled={loading} onClick={() => void load(next)}>{loading ? '正在加载…' : '查看更多'}</button>}
      <p className="sr-only" role="status">{games && `已展示 ${games.length} 款游戏`}</p>
    </section>
    <aside className="create-invitation"><Gamepad /><div><h2>有个想玩的点子？</h2><p>描述玩法、试玩调整，再把作品分享给大家。</p></div><Link to="/create" className="button subtle">打开创作台</Link></aside>
  </main>;
}

function Auth() {
  const { user, setUser } = useContext(AccountContext);
  const [register, setRegister] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [providers, setProviders] = useState<Array<'google' | 'github'>>([]);
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  const [query] = useSearchParams();
  const navigate = useNavigate();
  const requested = query.get('next') ?? '/create';
  const next = requested.startsWith('/') && !requested.startsWith('//') && !requested.includes('\\') ? requested : '/create';
  useEffect(() => { if (user) navigate(next, { replace: true }); }, [user, next, navigate]);
  useEffect(() => {
    const controller = new AbortController();
    void api<{ providers: Array<'google' | 'github'> }>('/auth/providers', { signal: controller.signal }).then(value => setProviders(value.providers)).catch(() => undefined);
    return () => controller.abort();
  }, []);
  useEffect(() => { if (error) errorMessage.current?.focus(); }, [error]);

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setSubmitting(true);
    setError('');
    try { setUser((await post<{ user: User }>(`/auth/${register ? 'register' : 'login'}`, fields)).user); }
    catch (error) { setError(problem(error)); }
    finally { setSubmitting(false); }
  }

  return <main id="main-content" tabIndex={-1} className="shell auth-layout">
    <aside className="auth-intro"><Gamepad /><h2>把你的创意，<br />做成一款游戏。</h2><p>登录后保存草稿，继续创作自己的游戏。</p><CreationSteps /><Link to="/" className="back-link">先去大厅玩一局</Link></aside>
    <section className="auth-panel" aria-labelledby="auth-title"><h1 id="auth-title">{register ? '创建账户' : '登录 ArcadeForge'}</h1><p className="auth-description">{register ? '保存你的第一个创意。' : '你的创意和草稿，都在这里。'}</p>
    {providers.length > 0 && <><div className="auth-providers">{providers.map(provider => <a className="button subtle" key={provider} href={`/api/auth/oauth/${provider}/start?next=${encodeURIComponent(next)}`}>使用 {provider === 'github' ? 'GitHub' : 'Google'} 登录</a>)}</div><div className="auth-divider">或使用邮箱</div></>}
    <form onSubmit={event => void authenticate(event)} aria-busy={submitting}>
      {register && <label>昵称<input name="displayName" minLength={1} maxLength={48} required autoComplete="nickname" /></label>}
      <label>邮箱<input type="email" inputMode="email" spellCheck={false} name="email" required maxLength={254} autoComplete="username" placeholder="you@example.com" /></label>
      <div className="password-field"><label htmlFor="password">密码</label><div className="password-input"><input id="password" type={showPassword ? 'text' : 'password'} name="password" minLength={register ? 8 : undefined} maxLength={128} required autoComplete={register ? 'new-password' : 'current-password'}
        aria-describedby={register ? 'register-password-hint' : undefined} /><button type="button" className="button text-button" aria-label={showPassword ? '隐藏密码' : '显示密码'} aria-pressed={showPassword} onClick={() => setShowPassword(value => !value)}>{showPassword ? '隐藏' : '显示'}</button></div>
        {register && <span id="register-password-hint">至少 8 个字符</span>}</div>
      {error && <p ref={errorMessage} tabIndex={-1} className="error-inline" role="alert">{error}</p>}
      <button className="button primary" disabled={submitting}>{submitting ? '正在验证…' : register ? '注册' : '登录'}</button>
    </form>
    {query.get('oauth') === 'declined' && <p className="error-inline" role="status">登录授权已取消。</p>}
    <button className="button text-button auth-switch" disabled={submitting} onClick={() => { setRegister(value => !value); setShowPassword(false); setError(''); }}>{register ? '已有账户，去登录' : '没有账户，去注册'}</button>
  </section></main>;
}

function Play() {
  const { id = '' } = useParams();
  const [game, setGame] = useState<Game>();
  const [access, setAccess] = useState<PlayAccess>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    setAccess(undefined);
    setGame(undefined);
    void Promise.all([api<Game>(`/games/${id}`), post<PlayAccess>(`/games/${id}/play-sessions`)]).then(([info, session]) => {
      if (active) { setGame(info); setAccess(session); }
    }).catch(error => { if (active) setError(problem(error)); });
    return () => { active = false; };
  }, [id, retry]);
  return <main id="main-content" tabIndex={-1} className="shell play-page"><Link className="back-link" to="/">← 游戏大厅</Link>
    {error ? <Failure message={error} retry={() => setRetry(value => value + 1)} /> : access && game ? <>
      <div className="play-intro"><div><h1>{game.title}</h1><p>{game.description}</p></div><div className="tags">{game.tags.map(tag => <span key={tag}>{tag}</span>)}</div></div>
      <p className="controls">{access.controlsHint}</p><Scene key={access.playSessionId} access={access} gameId={game.id} />
    </> : <div className="skeleton stage" role="status" aria-label="正在加载舞台" />}
  </main>;
}

function Create() {
  const { user } = useContext(AccountContext);
  const location = useLocation();
  const { gameId } = useParams();
  if (user === undefined) return <main id="main-content" tabIndex={-1} className="shell"><div className="notice" role="status">正在检查登录状态…</div></main>;
  if (!user) return <main id="main-content" tabIndex={-1} className="shell create-welcome"><Gamepad /><h1>让你的点子，成为下一局。</h1><p>说说你想玩的游戏，试玩、调整，再分享自己的作品。</p>
    <CreationSteps /><div className="actions"><Link className="button primary" to={`/auth?next=${encodeURIComponent((location.pathname + location.search))}`}>登录创作</Link><Link className="button subtle" to="/">先玩一局</Link></div><p className="welcome-note">登录后即可保存草稿与创作记录。</p></main>;
  return <CreateWorkspace key={`${user.id}:${gameId ?? 'new'}`} userId={user.id} />;
}

function RouteFocus() {
  const { pathname } = useLocation();
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    document.querySelector<HTMLElement>('#main-content')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function App() {
  const [user, setUser] = useState<User | null>();
  const [authError, setAuthError] = useState('');
  useEffect(() => {
    let active = true;
    void api<{ user: User }>('/auth/session').then(data => { if (active) setUser(current => current === undefined ? data.user : current); }).catch(error => {
      if (!active) return;
      if (!(error instanceof ApiError && error.status === 401)) setAuthError(problem(error));
      setUser(current => current === undefined ? null : current);
    });
    return () => { active = false; };
  }, []);
  return <BrowserRouter><AccountContext.Provider value={{ user, setUser }}><a href="#main-content" className="skip-link">跳到主要内容</a><Header /><RouteFocus />
    {authError && <div className="shell error-inline" role="status">{authError}</div>}
    <Routes><Route path="/" element={<Home />} /><Route path="/auth" element={<Auth />} />
      <Route path="/play/:id" element={<Play />} /><Route path="/create/:gameId?" element={<Create />} />
      <Route path="*" element={<main id="main-content" tabIndex={-1} className="shell"><div className="notice"><p>找不到该页面。</p><Link to="/">返回游戏大厅</Link></div></main>} /></Routes>
  </AccountContext.Provider></BrowserRouter>;
}

createRoot(document.getElementById('root')!).render(<App />);
