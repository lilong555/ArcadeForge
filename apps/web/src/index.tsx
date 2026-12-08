import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { PlayAccess } from '@arcadeforge/contracts';
import { api, ApiError, post, problem } from './api.js';
import type { Game, User } from './api.js';
import { Scene } from './scene.js';
import { CreateWorkspace } from './create.js';
import './style.css';

interface Account { user: User | null | undefined; setUser: (user: User | null) => void }
const AccountContext = createContext<Account>({ user: undefined, setUser: () => undefined });

function Brand() {
  return <Link to="/" className="brand" aria-label="ArcadeForge 首页"><span className="brand-mark" aria-hidden="true">✦</span><span>Arcade<span className="brand-end">Forge</span></span></Link>;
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
    {game.coverUrl && <img src={game.coverUrl} alt="" loading="lazy" />}
    <div className="card-body"><div className="card-title"><h3>{game.title}</h3><span aria-hidden="true">↗</span></div>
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
  const load = useCallback(async (offset: number) => {
    setError('');
    try {
      const response = await api<{ games: Game[]; nextOffset: number | null }>(`/games?offset=${offset}`);
      setGames(previous => offset ? [...(previous ?? []), ...response.games] : response.games);
      setNext(response.nextOffset);
    } catch (error) { setError(problem(error)); }
  }, []);
  useEffect(() => { void load(0); }, [load]);
  const featured = games?.find(game => game.coverUrl);
  return <main className="shell lobby">
    <section className="hero" aria-labelledby="home-title">
      {featured?.coverUrl && <img className="hero-art" src={featured.coverUrl} alt="" />}
      <div className="hero-copy"><h1 id="home-title">下一局，<br />由你创造。</h1>
        <p>在街机大厅试玩游戏，或者把自己的玩法变成下一款作品。</p>
        <div className="actions"><Link to="/create" className="button primary">开始创作 <span aria-hidden="true">→</span></Link>
          {featured && <Link to={featured.playUrl} className="button subtle">试玩{featured.title}</Link>}</div>
      </div>
    </section>
    <section className="gallery" aria-labelledby="gallery-title"><h2 id="gallery-title">游戏大厅</h2>
      {error && <Failure message={error} retry={() => void load(0)} />}
      {!games && !error && <div className="games" role="status" aria-label="正在加载游戏"><div className="skeleton" /><div className="skeleton" /></div>}
      {games?.length === 0 && <div className="notice">游戏大厅等候第一款作品。</div>}
      {games && <div className="games">{games.map(game => <Card key={game.id} game={game} />)}</div>}
      {next !== null && <button className="button subtle more" onClick={() => void load(next)}>查看更多</button>}
    </section>
  </main>;
}

function Auth() {
  const { user, setUser } = useContext(AccountContext);
  const [register, setRegister] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [providers, setProviders] = useState<Array<'google' | 'github'>>([]);
  const [error, setError] = useState('');
  const [query] = useSearchParams();
  const navigate = useNavigate();
  const requested = query.get('next') ?? '/create';
  const next = requested.startsWith('/') && !requested.startsWith('//') && !requested.includes('\\') ? requested : '/create';
  useEffect(() => { if (user) navigate(next, { replace: true }); }, [user, next, navigate]);
  useEffect(() => { void api<{ providers: Array<'google' | 'github'> }>('/auth/providers').then(value => setProviders(value.providers)).catch(() => undefined); }, []);

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setSubmitting(true);
    setError('');
    try { setUser((await post<{ user: User }>(`/auth/${register ? 'register' : 'login'}`, fields)).user); }
    catch (error) { setError(problem(error)); }
    finally { setSubmitting(false); }
  }

  return <main className="shell auth-layout"><section className="auth-panel"><h1>{register ? '创建账户' : '登录 ArcadeForge'}</h1>
    <form onSubmit={event => void authenticate(event)}>
      {register && <label>昵称<input name="displayName" minLength={1} maxLength={48} required autoComplete="nickname" /></label>}
      <label>邮箱<input type="email" name="email" required maxLength={254} autoComplete="username" /></label>
      <label>密码<input type="password" name="password" minLength={register ? 8 : undefined} maxLength={128} required autoComplete={register ? 'new-password' : 'current-password'}
        aria-describedby={register ? 'register-password-hint' : undefined} />
        {register && <span id="register-password-hint">至少 8 个字符</span>}</label>
      {error && <span className="error-inline" role="alert">{error}</span>}
      <button className="button primary" disabled={submitting}>{submitting ? '正在验证…' : register ? '注册' : '登录'}</button>
    </form>
    {query.get('oauth') === 'declined' && <p className="error-inline" role="status">登录授权已取消。</p>}
    {providers.length > 0 && <div className="actions">{providers.map(provider => <a className="button subtle" key={provider} href={`/api/auth/oauth/${provider}/start?next=${encodeURIComponent(next)}`}>使用 {provider === 'github' ? 'GitHub' : 'Google'} 登录</a>)}</div>}
    <button className="button text-button" onClick={() => { setRegister(value => !value); setError(''); }}>{register ? '已有账户，去登录' : '没有账户，去注册'}</button>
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
  return <main className="shell play-page"><Link className="back-link" to="/">← 游戏大厅</Link>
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
  if (user === undefined) return <main className="shell"><div className="notice">正在检查登录状态</div></main>;
  if (!user) return <main className="shell"><div className="notice"><p>登录后即可保存草稿与创作记录。</p>
    <Link className="button primary" to={`/auth?next=${encodeURIComponent((location.pathname + location.search))}`}>登录创作</Link></div></main>;
  return <CreateWorkspace key={`${user.id}:${gameId ?? 'new'}`} userId={user.id} />;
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
  return <BrowserRouter><AccountContext.Provider value={{ user, setUser }}><Header />
    {authError && <div className="shell error-inline" role="status">{authError}</div>}
    <Routes><Route path="/" element={<Home />} /><Route path="/auth" element={<Auth />} />
      <Route path="/play/:id" element={<Play />} /><Route path="/create/:gameId?" element={<Create />} />
      <Route path="*" element={<main className="shell"><div className="notice"><p>找不到该页面。</p><Link to="/">返回游戏大厅</Link></div></main>} /></Routes>
  </AccountContext.Provider></BrowserRouter>;
}

createRoot(document.getElementById('root')!).render(<App />);
