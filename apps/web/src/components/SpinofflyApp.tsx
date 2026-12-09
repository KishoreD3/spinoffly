'use client';

// Ported from the Figma Make prototype (AI Creator Producer Dashboard). Screens use sample data in Phase 1;
// Phase 2 replaces the sample constants with data from `@/lib/api`, screen by screen.
import { CAPTION_SOURCE, PIPELINE_STEPS, PLANS, formatMinutes, platformsFor, usageRefusal, type AccountsResponse, type MeDto, type ClipDetailDto, type ClipDto, type ClipVersionDto, type DashboardDto, type Language, type Platform, type PostDto, type VideoDto } from '@spinoffly/shared';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, api, readDuration, uploadVideo } from '@/lib/api';

/** The signed-in creator, their workspace and usage; null in sample mode (API unreachable). */
const MeContext = createContext<{ me: MeDto | null; refresh: () => void }>({ me: null, refresh: () => undefined });
const useMe = () => useContext(MeContext);

/** UI language labels -> API language codes. */
const LANGUAGE_CODES: Record<string, Language> = { English: 'english', Hinglish: 'hinglish', 'हिन्दी': 'hindi', Tamil: 'tamil', Tanglish: 'tanglish' };
const LANGUAGE_LABELS: Record<string, string> = { english: 'English', hinglish: 'Hinglish', hindi: 'हिन्दी', tamil: 'Tamil', tanglish: 'Tanglish' };

const VIDEO_KEY = 'spinoffly.videoId';
const rememberVideo = (id: string) => { try { localStorage.setItem(VIDEO_KEY, id); } catch { /* storage unavailable */ } };
const recallVideo = () => { try { return localStorage.getItem(VIDEO_KEY); } catch { return null; } };

const fmtDuration = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

/** What a clip card shows, whether the clip came from the API or the demo data. */
type UiClip = {
  id: string; rank: number; title: string; score: number; duration: string; reason: string;
  thumbnail?: string; start?: number; end?: number; status: 'suggested' | 'approved' | 'skipped'; demo?: boolean;
};

const toUiClip = (c: ClipDto, i: number): UiClip => ({
  id: c.id, rank: i + 1, title: c.title, score: c.score, duration: fmtDuration(c.endSeconds - c.startSeconds),
  reason: c.reasons.join(' · '), thumbnail: c.thumbnailUrl ?? undefined, start: c.startSeconds, end: c.endSeconds, status: c.status,
});

type Screen = 'dashboard' | 'onboarding' | 'upload' | 'clips' | 'editor' | 'publish' | 'debrief' | 'ideas' | 'settings';

type IconName =
  | 'loop' | 'dashboard' | 'upload' | 'clips' | 'calendar' | 'chart' | 'bulb' | 'settings'
  | 'youtube' | 'instagram' | 'tiktok' | 'linkedin' | 'x' | 'facebook' | 'check' | 'chevron' | 'edit' | 'play'
  | 'clock' | 'more' | 'trash' | 'link' | 'spark' | 'close' | 'arrow' | 'pause';

const ICONS: Record<IconName, ReactNode> = {
  loop: <><path d="M7 7h9.5a4.5 4.5 0 0 1 0 9H8" /><path d="m10 19-3-3 3-3M17 5l-3 2 3 2" /></>,
  dashboard: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
  upload: <><path d="M12 16V4m0 0L7 9m5-5 5 5" /><path d="M4 15v5h16v-5" /></>,
  clips: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="m10 9 5 3-5 3V9Z" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
  chart: <path d="M4 19V9m6 10V5m6 14v-7m5 7H2" />,
  bulb: <><path d="M9 18h6M10 22h4" /><path d="M8.3 15.7A7 7 0 1 1 16 15.5c-1 .8-1 1.4-1 2.5H9c0-1.1 0-1.6-.7-2.3Z" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.6v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z" /></>,
  youtube: <><rect x="2.5" y="6" width="19" height="12" rx="4" /><path d="m10 9 5 3-5 3V9Z" /></>,
  instagram: <><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><path d="M17.5 6.5h.01" /></>,
  tiktok: <><path d="M14 4v11.2a4.2 4.2 0 1 1-3-4V15a1.5 1.5 0 1 0 0 2.8" /><path d="M14 4c1 2.7 2.7 4 5 4" /></>,
  x: <path d="M5 4l14 16M19 4 5 20" />,
  facebook: <path d="M14 21v-8h3l.5-3.5H14V8c0-1 .4-1.7 1.8-1.7H18V3.2c-.4 0-1.5-.2-2.8-.2-2.7 0-4.2 1.6-4.2 4.6v2H8V13h3v8" />,
  linkedin: <><rect x="4" y="9" width="4" height="11" /><path d="M6 4.5v.1M12 20V9h4v2c.8-1.3 4-1.5 4 2.8V20" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  chevron: <path d="m9 18 6-6-6-6" />,
  edit: <><path d="m4 16-.8 4 4-.8L18 8.4 15.6 6 4 16Z" /><path d="m14 7 3 3" /></>,
  play: <path d="m9 7 8 5-8 5V7Z" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  more: <><circle cx="5" cy="12" r="1" fill="currentColor" /><circle cx="12" cy="12" r="1" fill="currentColor" /><circle cx="19" cy="12" r="1" fill="currentColor" /></>,
  trash: <path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6m4-6v6" />,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2" /></>,
  spark: <path d="m12 2 1.5 6.5L20 10l-6.5 1.5L12 18l-1.5-6.5L4 10l6.5-1.5L12 2Z" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
  pause: <path d="M9 6v12M15 6v12" />,
};

function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{ICONS[name]}</svg>;
}

function Button({ children, variant = 'primary', icon, onClick, className = '', type = 'button' }: {
  children: ReactNode; variant?: 'primary' | 'secondary' | 'dark' | 'ghost' | 'danger' | 'light'; icon?: IconName; onClick?: () => void; className?: string; type?: 'button' | 'submit';
}) {
  return <button type={type} className={`btn btn-${variant} ${className}`} onClick={onClick}>{icon && <Icon name={icon} size={17} />}<span>{children}</span></button>;
}

function PageTitle({ eyebrow, title, description, action }: { eyebrow?: ReactNode; title: ReactNode; description?: string; action?: ReactNode }) {
  return <header className="page-header"><div>{eyebrow && <p className="eyebrow">{eyebrow}</p>}<h1>{title}</h1>{description && <p className="page-description">{description}</p>}</div>{action}</header>;
}

function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'blue' | 'orange' | 'neutral' | 'dark' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

const navItems: { id: Screen; label: string; icon: IconName; soon?: boolean }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { id: 'upload', label: 'Upload', icon: 'upload' },
  { id: 'clips', label: 'Clip Picker', icon: 'clips' },
  { id: 'publish', label: 'Publish', icon: 'calendar' },
  { id: 'debrief', label: 'Debrief', icon: 'chart', soon: true },
  { id: 'ideas', label: 'Ideas', icon: 'bulb', soon: true },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

/** Sidebar strip of linked platforms; hidden while automatic posting is off (nothing is linked). */
function ConnectedStrip() {
  const { me } = useMe();
  const accounts = useAccounts();
  if (me && !me.features.autoPosting) return null;
  const linked = new Set(accounts?.accounts.map(a => a.platform));
  const shown = platformsFor(me?.workspace.country ?? 'IN');
  return <><p className="side-label">CONNECTED</p><div className="connected-icons">{shown.map(p => <span key={p} className={me && !linked.has(p) ? 'muted-platform' : ''}><Icon name={p} size={16} /></span>)}</div></>;
}

function UserRow() {
  const { me } = useMe();
  const [open, setOpen] = useState(false);
  const name = me?.user?.name ?? (me ? 'Local development' : 'Arjun Sharma');
  const initials = name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  const plan = me ? PLANS[me.workspace.plan].label : 'Creator';
  const signOut = async () => { await api.signOut().catch(() => undefined); window.location.href = '/'; };
  return <div className="plan-row">{me?.user?.image ? <img className="avatar" src={me.user.image} alt="" referrerPolicy="no-referrer" /> : <div className="avatar">{initials}</div>}<div><strong>{me?.workspace.plan === 'none' ? 'No plan yet' : `${plan}${me?.workspace.plan === 'trial' ? '' : ' plan'}`}</strong><small>{name}</small></div>
    {me?.user && <button className="icon-button" aria-label="Account menu" aria-expanded={open} onClick={() => setOpen(o => !o)}><Icon name="more" size={17} /></button>}
    {open && <div className="user-menu" role="menu"><small>{me?.user?.email}</small><button role="menuitem" onClick={signOut}>Sign out</button></div>}</div>;
}

function SignIn({ unavailable }: { unavailable?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const google = async () => {
    setBusy(true); setError('');
    try {
      const { url } = await api.signInWithGoogle();
      if (url) window.location.href = url; else throw new Error('Sign-in did not start');
    } catch (e) {
      setBusy(false);
      setError(e instanceof ApiError && e.status === 404 ? 'Google sign-in is not set up on this server yet.' : e instanceof Error ? e.message : 'Could not sign in');
    }
  };
  return <main className="signin-page"><section className="signin-card">
    <div className="brand"><svg className="brand-mark" viewBox="0 0 36 36" aria-hidden="true"><circle cx="14" cy="18" r="10" fill="currentColor" /><path d="M21 13.5 27 10M21 22.5l6 3.5" stroke="currentColor" strokeWidth="2" /><circle cx="29.5" cy="8.5" r="4.5" fill="currentColor" /><circle cx="29.5" cy="27.5" r="4.5" fill="currentColor" /></svg><span>Spinoffly</span></div>
    <h1>Turn one long video into a week of shorts, in your own language.</h1>
    <p>Built for how India speaks: Hinglish, Hindi, Tamil and Tanglish, not just English.</p>
    <Button className="full-button" onClick={unavailable ? undefined : google}>{busy ? 'Opening Google…' : 'Continue with Google'}</Button>
    {(error || unavailable) && <p className="render-status warn">{error || 'Sign-in is not set up on this server yet.'}</p>}
    <small>Your first video is free, up to 60 minutes. No card needed.</small>
  </section></main>;
}

function Sidebar({ screen, setScreen }: { screen: Screen; setScreen: (s: Screen) => void }) {
  const [moreOpen, setMoreOpen] = useState(false);
  const go = (destination: Screen) => { setScreen(destination); setMoreOpen(false); };
  return <><aside className="sidebar">
    <button className="brand" onClick={() => setScreen('dashboard')} aria-label="Spinoffly dashboard"><svg className="brand-mark" viewBox="0 0 36 36" aria-hidden="true"><circle cx="14" cy="18" r="10" fill="currentColor" /><path d="M21 13.5 27 10M21 22.5l6 3.5" stroke="currentColor" strokeWidth="2" /><circle cx="29.5" cy="8.5" r="4.5" fill="currentColor" /><circle cx="29.5" cy="27.5" r="4.5" fill="currentColor" /></svg><span>Spinoffly</span></button>
    <nav className="side-nav" aria-label="Main navigation">
      {navItems.map(item => <button key={item.id} className={`nav-item ${screen === item.id || (screen === 'editor' && item.id === 'clips') ? 'active' : ''}`} onClick={() => setScreen(item.id)}>
        <Icon name={item.icon} size={19} /><span>{item.label}</span>{item.soon && <span className="soon-badge">Soon</span>}
      </button>)}
    </nav>
    <div className="sidebar-bottom">
      <ConnectedStrip />
      <button className="setup-link" onClick={() => setScreen('onboarding')}>Account setup <Icon name="chevron" size={15} /></button>
      <UserRow />
    </div>
  </aside>
  <nav className="mobile-nav" aria-label="Mobile navigation">
    {navItems.filter(item => ['dashboard', 'clips', 'publish', 'debrief'].includes(item.id)).map(item => <button key={item.id} className={screen === item.id ? 'active' : ''} onClick={() => go(item.id)}><Icon name={item.icon} size={20} /><span>{item.label.replace(' Picker', '')}</span></button>)}
    <button className={moreOpen || ['upload', 'ideas', 'settings', 'onboarding'].includes(screen) ? 'active' : ''} onClick={() => setMoreOpen(true)}><Icon name="more" size={20} /><span>More</span></button>
  </nav>
  {moreOpen && <><button className="more-scrim" aria-label="Close more menu" onClick={() => setMoreOpen(false)} /><section className="more-sheet"><div className="sheet-handle" /><div className="drawer-header"><h2>More</h2><button className="icon-button" onClick={() => setMoreOpen(false)} aria-label="Close"><Icon name="close" /></button></div>{([
    ['upload', 'Upload', 'upload'], ['ideas', 'Ideas', 'bulb'], ['settings', 'Settings', 'settings'], ['onboarding', 'Account setup', 'loop'],
  ] as const).map(([id, label, icon]) => <button key={id} onClick={() => go(id)}><Icon name={icon} /><span>{label}</span><Icon name="chevron" size={17} /></button>)}</section></>}</>;
}

function StatTile({ label, value, sub, positive }: { label: string; value: string; sub: string; positive?: boolean }) {
  return <article className="stat-tile"><p className="stat-label">{label}</p><p className="stat-value">{value}</p><p className={positive ? 'positive' : 'muted'}>{sub}</p></article>;
}

function LanguagePills({ selected, onSelect, includeOther = false }: { selected: string; onSelect: (v: string) => void; includeOther?: boolean }) {
  const values = includeOther ? ['English', 'Hinglish', 'Hindi', 'Tamil', 'Tanglish', 'Other'] : ['English', 'Hinglish', 'हिन्दी', 'Tamil', 'Tanglish'];
  return <div className="pill-group" role="group" aria-label="Caption language">{values.map(v => <button key={v} className={selected === v ? 'selected' : ''} aria-pressed={selected === v} onClick={() => onSelect(v)}>{v}</button>)}</div>;
}

function PlatformIcon({ platform }: { platform: string }) {
  const map: Record<string, IconName> = { YouTube: 'youtube', Instagram: 'instagram', TikTok: 'tiktok', LinkedIn: 'linkedin', Shorts: 'youtube', Reels: 'instagram', X: 'x', Facebook: 'facebook' };
  return <span className={`platform-icon ${platform.toLowerCase().replace(' ', '-')}`}><Icon name={map[platform] || 'play'} size={17} /></span>;
}

const clipData = [
  { id: 1, title: 'Kya aapko pata hai brands kitna pay karte hain?', score: 92, duration: '0:42', reason: 'Question opener · pricing topic · answers a question asked 47 times in your comments' },
  { id: 2, title: 'The invoice I chased for 6 months', score: 84, duration: '0:36', reason: 'Story clip · best on Shorts for you · suggest English captions' },
  { id: 3, title: '5 apps I use every day', score: 41, duration: '0:29', reason: 'List-style clips have been flat for you 3 weeks running. Generic tools would rank this high.' },
  { id: 4, title: 'The usage rights line most creators miss', score: 38, duration: '0:34', reason: 'Useful detail · narrower topic than your usual pricing clips' },
  { id: 5, title: 'My first ₹1 lakh brand month', score: 35, duration: '0:48', reason: 'Personal milestone · moderate saves predicted on Reels' },
  { id: 6, title: 'Never send a rate without this question', score: 33, duration: '0:31', reason: 'Question hook · overlaps with a clip you posted last month' },
  { id: 7, title: 'Freelancing advice I would ignore', score: 29, duration: '0:39', reason: 'Opinion clip · lower topic match for your current audience' },
  { id: 8, title: 'How I structure a brand proposal', score: 26, duration: '0:45', reason: 'Educational clip · slow first three seconds' },
  { id: 9, title: 'The creator tool I stopped paying for', score: 22, duration: '0:27', reason: 'List-style topic · category has been flat for three weeks' },
];

const languageCaptions: Record<string, [string, string, string]> = {
  English: ['Are brands underpaying you? Here is how I tripled my rates in 40 seconds.', 'Why are brands underpaying you? The exact rate math I use.', "Most creators price by guesswork. Here's the 3-line formula that tripled my rates…"],
  Hinglish: ['Brands aapko kam pay kar rahe hain? Maine rates 3× kaise kiye, 40 sec mein.', 'Brand rates guess mat karo. Yeh exact calculation use karo.', 'Most creators rates guess karte hain. Yeh 3-line formula ne mere rates triple kiye…'],
  'हिन्दी': ['क्या ब्रांड आपको कम पैसे दे रहे हैं? मैंने अपने रेट तीन गुना कैसे किए।', 'ब्रांड आपको कम भुगतान क्यों करते हैं? मेरा सटीक रेट फ़ॉर्मूला।', 'अधिकतर क्रिएटर अंदाज़े से कीमत तय करते हैं। यह है मेरा तीन लाइन का फ़ॉर्मूला…'],
  Tamil: ['பிராண்டுகள் உங்களுக்கு குறைவாக பணம் தருகிறார்களா? என் கட்டணத்தை 3 மடங்கு உயர்த்திய விதம்.', 'பிராண்டுகள் ஏன் குறைவாக செலுத்துகின்றன? நான் பயன்படுத்தும் சரியான கணக்கு.', 'பல படைப்பாளிகள் ஊகித்து விலை சொல்கிறார்கள். என் மூன்று வரி சூத்திரம் இதோ…'],
};

const platformTimes = [
  { platform: 'Instagram', time: 'Tue 7:30 pm' },
  { platform: 'YouTube', time: 'Wed 6:00 pm' },
  { platform: 'LinkedIn', time: 'Thu 9:00 am' },
];

function VideoThumb({ duration, rank, wide = false, clip = 1, fit, src, caption }: { duration?: string; rank?: number; wide?: boolean; clip?: number; fit?: number; src?: string; caption?: string }) {
  const captions = ['RATE MATH', 'INVOICE STORY', 'DAILY APPS'];
  const n = ((clip - 1) % 3) + 1;
  return <div className={`video-thumb clip-${n} ${wide ? 'wide' : ''}`}><img src={src ?? `/images/creator-${n}.webp`} alt="" width={480} height={860} loading="lazy" decoding="async" /><span className="thumb-shade" />{(caption ?? (src ? undefined : captions[n - 1])) && <strong className="thumb-caption">{caption ?? captions[n - 1]}</strong>}{rank && <span className="rank">#{rank}</span>}{fit !== undefined && <span className={`thumb-fit ${fit < 70 ? 'weak' : ''}`}>{fit} fit</span>}<span className="play-dot"><Icon name="play" size={17} /></span>{duration && <span className="duration">{duration}</span>}</div>;
}

function ClipCard({ clip, selected, approved, onSelect, onApprove, onSkip, onTrim }: {
  clip: UiClip; selected: boolean; approved: boolean; onSelect: () => void; onApprove: () => void; onSkip: () => void; onTrim: () => void;
}) {
  const weak = clip.score < 50;
  return <article className={`clip-card ${selected ? 'selected' : ''} ${approved ? 'approved just-approved' : ''}`}>
    <button className="clip-select" onClick={onSelect} aria-label={`Select clip: ${clip.title}`} aria-pressed={selected}>
      <VideoThumb duration={clip.duration} rank={clip.rank} clip={clip.rank} fit={clip.score} src={clip.thumbnail} />
      <div className="clip-info">
        <div className="clip-top"><h3>“{clip.title}”</h3></div>
        <p className="reason">{clip.reason}</p>
      </div></button>
    <div className="clip-actions">
      {approved ? <span className="approved-badge"><span><Icon name="check" size={13} /></span>Approved</span> : <span className="approve-wrap"><button className="clip-icon-action approve" onClick={onApprove} aria-label={weak ? 'Approve anyway' : 'Approve'} title={weak ? 'Approve anyway' : 'Approve'}><Icon name="check" size={18} /></button></span>}
      {approved && <span className="burst">{Array.from({ length: 9 }).map((_, i) => <i className={`burst-dot dot-${i + 1}`} key={i} />)}</span>}
      <button className="clip-icon-action" onClick={onSkip} aria-label="Skip" title="Skip"><Icon name="close" size={18} /></button>
      <button className="clip-icon-action" onClick={onTrim} aria-label="Trim" title="Trim"><Icon name="edit" size={18} /></button>
    </div>
  </article>;
}

function PlatformVersionCard({ item, onSave }: { item: { platform: string; time: string; caption: string; hook?: string }; onSave?: (caption: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [caption, setCaption] = useState(item.caption);
  useEffect(() => setCaption(item.caption), [item.caption]);
  const label = ({ Instagram: 'Instagram Reels', YouTube: 'YouTube Shorts', LinkedIn: 'LinkedIn post', X: 'X post' } as Record<string, string>)[item.platform] ?? item.platform;
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    // YouTube uses the hook as the title; the others take the caption.
    await navigator.clipboard?.writeText(item.platform === 'YouTube' && item.hook ? `${item.hook}\n\n${caption}` : caption).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  const save = async () => {
    if (onSave && caption !== item.caption) {
      setSaving(true);
      try { await onSave(caption); } catch { setCaption(item.caption); } finally { setSaving(false); }
    }
    setEditing(false);
  };
  return <article className="version-card"><div className="version-heading"><div><PlatformIcon platform={item.platform} /><strong>{label}</strong></div><span>{item.time}</span></div>{item.hook && !editing && <p className="version-hook">“{item.hook}”</p>}{editing ? <><textarea className="caption-edit" aria-label={`${label} caption`} value={caption} onChange={e => setCaption(e.target.value)} /><Button variant="secondary" onClick={save}>{saving ? 'Saving…' : 'Save'}</Button></> : <p>{caption}</p>}<div className="version-actions"><button className="text-link" onClick={copy}>{copied ? 'Copied' : 'Copy caption'}</button><button className="icon-button" aria-label={`Edit ${item.platform} caption`} onClick={() => setEditing(true)}><Icon name="edit" size={17} /></button></div></article>;
}

function Toast({ message, action, onAction, onDismiss }: { message: string; action?: string; onAction?: () => void; onDismiss?: () => void }) {
  // Only a new message restarts the timer; re-renders of the parent (polling) must not keep the toast up.
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => { const timer = window.setTimeout(() => dismiss.current?.(), 4000); return () => window.clearTimeout(timer); }, [message]);
  return <div className="toast" role="status"><span className="toast-check"><Icon name="check" size={15} /></span><span>{message}</span>{action && <button onClick={onAction}>{action}</button>}</div>;
}

function SectionHeading({ title, action }: { title: string; action?: ReactNode }) {
  return <div className="section-heading"><h2>{title}</h2>{action}</div>;
}

function EmptyUpload({ setScreen }: { setScreen: (s: Screen) => void }) {
  return <section className="empty-upload"><span className="empty-icon"><Icon name="upload" size={28} /></span><h2>Upload your first long video</h2><p>Drop in a podcast, vlog, or talk. Spinoffly finds the moments worth clipping and writes captions in your language.</p><Button onClick={() => setScreen('upload')}>Choose a video</Button><small>MP4 or MOV</small></section>;
}

function ComingSoon({ title, heading, body }: { title: string; heading: string; body: string }) {
  return <div><PageTitle title={title} /><section className="card coming-soon"><Badge>Coming soon</Badge><h2>{heading}</h2><p>{body}</p></section></div>;
}

/** The signed-in dashboard: only real numbers. */
function RealDashboard({ me, setScreen, onOpenVideo }: { me: MeDto; setScreen: (s: Screen) => void; onOpenVideo: (id: string) => void }) {
  const [data, setData] = useState<DashboardDto | null>(null);
  const upcoming = useUpcoming();
  useEffect(() => { api.dashboard().then(setData).catch(() => undefined); }, []);
  const first = me.user?.name?.split(' ')[0] ?? 'there';
  const u = me.usage;
  const left = Math.max(0, u.limitMinutes - u.usedMinutes);
  const statusLabel: Record<VideoDto['status'], string> = { uploading: 'Uploading', uploaded: 'Uploaded', processing: 'Finding clips', ready: 'Clips ready', failed: 'Failed' };
  return <div>
    <PageTitle title={`Hi, ${first}.`} description={u.plan === 'none' ? 'Choose a plan to start: your first video is ₹99.' : `${PLANS[u.plan].label}: ${formatMinutes(left)} of video left${u.plan === 'trial' ? '' : ' this month'}.`} action={<Button onClick={() => setScreen('upload')} icon="upload">Upload video</Button>} />
    {!data ? <div className="skeleton version-skeleton" /> : data.recentVideos.length === 0 ? <EmptyUpload setScreen={setScreen} /> : <>
      <div className="stat-grid-real">
        <StatTile label="Videos this month" value={String(data.videosThisMonth)} sub={`${formatMinutes(u.usedMinutes)} used`} />
        <StatTile label="Clips found" value={String(data.clipsFound)} sub="across all videos" />
        <StatTile label="Clips approved" value={String(data.clipsApproved)} sub="final videos made on approval" />
        {me.features.autoPosting
          ? <StatTile label="Posts" value={String(data.postsUpcoming)} sub={`upcoming · ${data.postsLive} live`} />
          : <StatTile label="Video left" value={formatMinutes(left)} sub={u.resetsAt ? 'resets on the 1st' : 'on this plan'} />}
      </div>
      <SectionHeading title="Recent videos" />
      <div className="card schedule-list recent-videos">{data.recentVideos.map(v => <div className="schedule-row" key={v.id}><span className="platform-icon"><Icon name="play" size={17} /></span><div><strong>{v.title}</strong><small>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(v.createdAt))}{v.durationSeconds ? ` · ${formatMinutes(v.durationSeconds / 60)}` : ''}{v.status === 'failed' && v.error ? ` · ${v.error}` : ''}</small></div><Badge tone={v.status === 'ready' ? 'blue' : v.status === 'failed' ? 'orange' : 'neutral'}>{statusLabel[v.status]}</Badge>{v.status === 'ready' && <Button variant="secondary" onClick={() => { onOpenVideo(v.id); setScreen('clips'); }}>Open clips</Button>}</div>)}</div>
      {me.features.autoPosting && <><SectionHeading title="Upcoming posts" action={<button className="text-link" onClick={() => setScreen('publish')}>Open calendar <Icon name="arrow" size={15} /></button>} />
        <div className="card schedule-list">{!upcoming || upcoming.length === 0 ? <p className="panel-helper">Nothing scheduled for the next 7 days.</p> : upcoming.slice(0, 5).map(p => <div className="schedule-row" key={p.id}><PlatformIcon platform={PLATFORM_LABELS[p.platform]} /><div><strong>{p.title}</strong><small>{p.scheduledAt ? fmtWhen(p.scheduledAt, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''}</small></div><Badge tone={statusTone(STATUS_LABELS[p.status])}>{STATUS_LABELS[p.status]}</Badge></div>)}</div></>}
    </>}
  </div>;
}

const DEMO_SCHEDULE = [
  ['Instagram', 'Brands aapko kam pay kar rahe hain?', 'Today · 7:30 pm', 'Scheduled'],
  ['YouTube', 'Why are brands underpaying you?', 'Tomorrow · 6:00 pm', 'Scheduled'],
  ['LinkedIn', 'Most creators price by guesswork', 'Thu · 9:00 am', 'Draft'],
  ['Instagram', '6 mahine invoice chase kiya', 'Fri · 7:30 pm', 'Scheduled'],
  ['YouTube', 'The only 5 creator apps I pay for', 'Sat · 11:00 am', 'Draft'],
];

/** The next week of posts, or null while loading / when the API is unreachable (sample rows then). */
function useUpcoming() {
  const [upcoming, setUpcoming] = useState<PostDto[] | null>(null);
  useEffect(() => {
    const now = new Date();
    api.posts(now, new Date(now.getTime() + 7 * 86_400_000)).then(p => setUpcoming(p.filter(x => x.status !== 'posted'))).catch(() => setUpcoming(null));
  }, []);
  return upcoming;
}

function Dashboard({ setScreen, demoEmpty = false, onOpenVideo }: { setScreen: (s: Screen) => void; demoEmpty?: boolean; onOpenVideo: (id: string) => void }) {
  const { me } = useMe();
  if (me && !demoEmpty) return <RealDashboard me={me} setScreen={setScreen} onOpenVideo={onOpenVideo} />;
  return <SampleDashboard setScreen={setScreen} demoEmpty={demoEmpty} />;
}

function SampleDashboard({ setScreen, demoEmpty }: { setScreen: (s: Screen) => void; demoEmpty: boolean }) {
  const upcoming = useUpcoming();
  if (demoEmpty) return <div><PageTitle title="Good morning, Arjun." /><EmptyUpload setScreen={setScreen} /></div>;
  return <div>
    <PageTitle title="Good morning, Arjun." description="Your content week is in motion." action={<Button onClick={() => setScreen('upload')} icon="upload">Upload video</Button>} />
    <section className="summary-band"><div><p className="eyebrow">THIS WEEK</p><h2>Three clips are ready for your review.</h2></div><div className="summary-metrics"><div><strong>3</strong><span>Ready</span></div><div><strong>8</strong><span>Scheduled</span></div><div><strong>Tue · 7:30 pm</strong><span>Next post</span></div></div></section>
    <SectionHeading title="Ready for review" action={<button className="text-link" onClick={() => setScreen('clips')}>View all <Icon name="arrow" size={15} /></button>} />
    <div className="review-strip">{clipData.slice(0, 3).map((clip) => <button key={clip.id} className="mini-clip" onClick={() => setScreen('clips')}><VideoThumb duration={clip.duration} wide clip={clip.id} /><span className={`mini-score ${clip.score < 50 ? 'weak' : ''}`}>{clip.score} fit</span><strong>“{clip.title}”</strong><small>{clip.reason.split(' · ')[0]}</small></button>)}</div>
    <SectionHeading title="Upcoming schedule" action={<button className="text-link" onClick={() => setScreen('publish')}>Open calendar <Icon name="arrow" size={15} /></button>} />
    <div className="card schedule-list">{upcoming
      ? (upcoming.length === 0 ? <p className="panel-helper">Nothing scheduled for the next 7 days.</p> : upcoming.slice(0, 5).map(p => <div className="schedule-row" key={p.id}><PlatformIcon platform={PLATFORM_LABELS[p.platform]} /><div><strong>{p.title}</strong><small>{p.scheduledAt ? fmtWhen(p.scheduledAt, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''}</small></div><Badge tone={statusTone(STATUS_LABELS[p.status])}>{STATUS_LABELS[p.status]}</Badge></div>))
      : DEMO_SCHEDULE.map(([p, title, time, status]) => <div className="schedule-row" key={title}><PlatformIcon platform={p!} /><div><strong>{title}</strong><small>{time}</small></div><Badge tone={status === 'Scheduled' ? 'blue' : 'neutral'}>{status}</Badge></div>)}</div>
  </div>;
}

function Onboarding({ setScreen }: { setScreen: (s: Screen) => void }) {
  const { me, refresh } = useMe();
  const skipConnect = !!me && !me.features.autoPosting;
  const [step, setStep] = useState(skipConnect ? 2 : 1);
  const [language, setLanguage] = useState('Hinglish');
  const [samples, setSamples] = useState('');
  const [saving, setSaving] = useState(false);
  const saveVoice = async () => {
    if (!me) { setScreen('dashboard'); return; }
    setSaving(true);
    try {
      const voiceSamples = samples.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 10);
      await api.updateWorkspace({ ...(LANGUAGE_CODES[language] ? { defaultLanguage: LANGUAGE_CODES[language] } : {}), ...(voiceSamples.length ? { voiceSamples } : {}) });
      refresh();
      setStep(3);
    } catch (e) { setToast(e instanceof Error ? e.message : 'Could not save'); } finally { setSaving(false); }
  };
  const [toast, setToast] = useState('');
  const accounts = useAccounts();
  const linked = new Set(accounts?.accounts.map(a => PLATFORM_LABELS[a.platform]));
  const platforms = [
    ['YouTube', 'Post Shorts with a title written for search.'],
    ['Instagram', 'Schedule Reels with captions in your language.'],
    ['Facebook', 'Share the same Reel to your Page.'],
    ['LinkedIn', 'Turn strong moments into concise posts.'],
    ['X', 'Post the clip with a one-line hook.'],
  ].map(([p, note]) => [p, note, linked.has(p)] as const);
  return <div className="onboarding">
    <PageTitle eyebrow="WELCOME TO SPINOFFLY" title="Turn one video into a week of posts." description="Clips ranked by what you keep, with captions in your voice and your language." />
    <div className="stepper">{['Connect', 'Your voice', 'First upload'].map((label, i) => (skipConnect && i === 0 ? null : <button key={label} className={step === i + 1 ? 'active' : ''} onClick={() => setStep(i + 1)}><span>{skipConnect ? i : i + 1}</span>{label}</button>))}</div>
    {step === 1 && <><div className="connect-grid">{platforms.map(([p, note, connected]) => <article className="connect-card" key={p}><PlatformIcon platform={p} /><div><h3>{p}</h3><p>{note}</p></div>{connected ? <Badge tone="blue"><Icon name="check" size={14} /> Connected</Badge> : <Button variant="secondary" onClick={() => setScreen('settings')}>Connect</Button>}</article>)}</div><p className="approval-note"><Icon name="check" size={16} /> Spinoffly never posts without your approval.</p><div className="form-footer"><span /><Button onClick={() => setStep(2)}>Continue to your voice <Icon name="arrow" size={16} /></Button></div></>}
    {step === 2 && <div className="card onboarding-form"><p className="eyebrow">YOUR DEFAULT CAPTION LANGUAGE</p><h2>How do you naturally speak to your audience?</h2><LanguagePills selected={language} onSelect={setLanguage} /><label className="field-label" htmlFor="past-captions">Paste 3 past captions, one per line</label><textarea id="past-captions" value={samples} onChange={e => setSamples(e.target.value)} placeholder={'Ek honest baat about brand deals…\nPricing ka simple formula jo actually kaam karta hai…\nRate card share kar raha hoon 👇'} /><p className="helper">Spinoffly writes captions in this voice: your rhythm, your words, and how much English you mix in.</p><div className="form-footer">{skipConnect ? <span /> : <Button variant="secondary" onClick={() => setStep(1)}>Back</Button>}<Button onClick={saveVoice}>{saving ? 'Saving…' : 'Save voice & continue'}</Button></div></div>}
    {step === 3 && <EmptyUpload setScreen={setScreen} />}
    {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
  </div>;
}

const PROCESS_LABELS = ['Uploading', ...PIPELINE_STEPS.map(s => s.label)];

/** Shows real progress: upload percentage, then each pipeline step as the worker reports it. */
function Processing({ title, active, uploadPct, error }: { title: string; active: number; uploadPct: number; error?: string }) {
  const pct = active === 0 ? Math.round(uploadPct * 25) : 25 + active * 25;
  return <section className="card processing" aria-live="polite"><div className="processing-visual"><Icon name="spark" size={30} /><div className="wave">{Array.from({ length: 22 }).map((_, i) => <span key={i} />)}</div></div><p className="eyebrow">PROCESSING {title.toUpperCase()}</p><h2>{error ? 'Something went wrong' : active === 0 ? `Uploading · ${Math.round(uploadPct * 100)}%` : PROCESS_LABELS[active]}</h2><p>{error ?? 'You can leave this page. Your clips will be waiting.'}</p><div className="progress-track"><span style={{ width: `${Math.min(pct, 100)}%`, transition: 'width .4s ease' }} /></div><div className="process-steps">{PROCESS_LABELS.map((s, i) => <div className={i < active ? 'done' : i === active ? 'active' : ''} key={s}><span>{i < active ? <Icon name="check" size={14} /> : i + 1}</span>{s}</div>)}</div></section>;
}

/** Index into PROCESS_LABELS for a video's current state. */
function activeStep(video: VideoDto): number {
  const steps = video.steps ?? [];
  let active = 1;
  PIPELINE_STEPS.forEach((s, i) => { if (steps.some(j => j.kind === s.kind && j.status === 'succeeded')) active = i + 2; });
  return Math.min(active, PROCESS_LABELS.length - 1);
}

function Upload({ setScreen, notify, onVideo }: { setScreen: (screen: Screen) => void; notify: (message: string) => void; onVideo: (id: string) => void }) {
  const [language, setLanguage] = useState('Hinglish');
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [phase, setPhase] = useState<{ active: number; pct: number; error?: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const { me, refresh } = useMe();
  const [duration, setDuration] = useState<number | null>(null);
  const blocked = me ? usageRefusal(me.usage, 0) : null;
  useEffect(() => { if (me) setLanguage(LANGUAGE_LABELS[me.workspace.defaultLanguage] === 'हिन्दी' ? 'हिन्दी' : LANGUAGE_LABELS[me.workspace.defaultLanguage] ?? 'Hinglish'); }, [me]);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (!['video/mp4', 'video/quicktime'].includes(f.type)) { notify('Please choose an MP4 or MOV file'); return; }
    // Check the plan before uploading gigabytes that would be refused.
    const seconds = await readDuration(f);
    const refusal = me && seconds ? usageRefusal(me.usage, seconds / 60) : null;
    if (refusal) { notify(refusal); return; }
    setDuration(seconds);
    setFile(f);
  };

  const start = async () => {
    if (!file) { input.current?.click(); return; }
    const title = file.name.replace(/\.[^.]+$/, '').slice(0, 200) || 'Untitled video';
    setPhase({ active: 0, pct: 0 });
    try {
      const video = await uploadVideo(file, title, pct => setPhase({ active: 0, pct }), duration, LANGUAGE_CODES[language]);
      onVideo(video.id);
      setPhase({ active: 1, pct: 1 });
      // Poll until the clips are ready; the screen updates as each step finishes.
      for (;;) {
        await new Promise(r => setTimeout(r, 2000));
        const v = await api.getVideo(video.id);
        if (v.status === 'failed') { refresh(); setPhase({ active: activeStep(v), pct: 1, error: v.error && v.error !== 'A processing step failed' ? v.error : 'A processing step failed. We have been notified; try again shortly.' }); return; }
        const found = v.steps?.some(s => s.kind === 'video.find_clips' && s.status === 'succeeded');
        if (found) { refresh(); notify('Your clips are ready'); setScreen('clips'); return; }
        setPhase({ active: activeStep(v), pct: 1 });
      }
    } catch (err) {
      setPhase(p => ({ active: p?.active ?? 0, pct: p?.pct ?? 0, error: err instanceof Error ? err.message : 'Upload failed' }));
    }
  };

  const usage = me?.usage;
  const usageLine = !usage || usage.plan === 'none' ? null : usage.plan === 'trial'
    ? (usage.trialUsed ? 'Your trial video is used.' : `Try it: one video, up to ${usage.maxVideoMinutes} min.`)
    : `${PLANS[usage.plan].label}: ${formatMinutes(usage.usedMinutes)} of ${formatMinutes(usage.limitMinutes)} used this month · videos up to ${formatMinutes(usage.maxVideoMinutes)}.`;
  return <div><PageTitle eyebrow="NEW PROJECT" title="Upload a long video" description="Spinoffly transcribes it, finds the moments worth clipping, and ranks them by what you tend to keep." />
    {usageLine && !(blocked && !phase) && <p className="usage-line"><Icon name="clock" size={15} /> {usageLine}</p>}
    {!phase && blocked ? <section className="card usage-blocked"><h2>{blocked}</h2><p>{usage?.plan === 'none' ? 'Your first video costs ₹99, up to 30 minutes. The Creator plan is ₹999 a month for 4 hours of video.' : 'The Creator plan is ₹999 a month for 4 hours of video.'} Plans are switched on by hand during the beta; ask us and we'll set yours up.</p></section>
    : !phase ? <><section className={`upload-zone ${dragging ? 'dragging' : ''}`} onDragOver={e => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={e => { e.preventDefault(); setDragging(false); pick(e.dataTransfer.files[0]); }}>
      <span className="empty-icon"><Icon name="upload" size={28} /></span><h2>{file ? file.name : 'Drop your video here'}</h2><p>{file ? `${(file.size / 1024 ** 2).toFixed(0)} MB${duration ? ` · ${formatMinutes(duration / 60)}` : ''} · ready to upload` : `MP4, MOV · up to ${formatMinutes(usage?.maxVideoMinutes ?? 120)} · 10 GB max`}</p>
      <input ref={input} type="file" accept="video/mp4,video/quicktime" hidden onChange={e => pick(e.target.files?.[0])} />
      <Button variant="secondary" onClick={() => input.current?.click()}>{file ? 'Choose a different file' : 'Choose from computer'}</Button></section>
      <section className="card upload-options"><div className="option-row"><div><strong>Spoken language</strong><small>How you talk in this video. Captions in other languages can be added later.</small></div><LanguagePills selected={language} onSelect={setLanguage} /></div><div className="upload-submit"><Button onClick={start}>{file ? 'Find my best clips' : 'Choose a video first'}</Button></div></section></>
      : <><Processing title={file?.name.replace(/\.[^.]+$/, '') ?? 'video'} active={phase.active} uploadPct={phase.pct} error={phase.error} />{phase.error && <div className="upload-submit"><Button variant="secondary" onClick={() => setPhase(null)}>Try again</Button></div>}</>}
  </div>;
}

function Skeleton({ type }: { type: 'clips' | 'debrief' }) {
  return <div className="skeleton-page" aria-busy="true"><div className="skeleton sk-eyebrow" /><div className="skeleton sk-title" /><div className={type === 'clips' ? 'picker-layout' : 'stats-grid'}>{Array.from({ length: type === 'clips' ? 5 : 4 }).map((_, i) => <div className="skeleton-card" key={i}><div className="skeleton sk-block" /><div><div className="skeleton sk-line wide" /><div className="skeleton sk-line" /><div className="skeleton sk-line short" /></div></div>)}</div></div>;
}

const demoClips: UiClip[] = clipData.map(c => ({ id: String(c.id), rank: c.id, title: c.title, score: c.score, duration: c.duration, reason: c.reason, status: 'suggested', demo: true }));
const PLATFORM_ORDER: Record<string, { label: string; time: string }> = {
  instagram: { label: 'Instagram', time: 'Tue 7:30 pm' },
  youtube: { label: 'YouTube', time: 'Wed 6:00 pm' },
  linkedin: { label: 'LinkedIn', time: 'Thu 9:00 am' },
  x: { label: 'X', time: 'Thu 1:00 pm' },
};

/** Loads the creator's latest video and its clips; falls back to demo data when the API is unreachable. */
function useClips(videoId: string | null) {
  const [state, setState] = useState<{ loading: boolean; video: VideoDto | null; clips: UiClip[] }>({ loading: true, video: null, clips: [] });
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const videos = videoId ? [await api.getVideo(videoId)] : await api.listVideos();
        const video = videos.find(v => v.status === 'ready' || v.status === 'processing') ?? null;
        const clips = video ? (await api.listClips(video.id)).map(toUiClip) : [];
        if (live) setState({ loading: false, video, clips: clips.length ? clips : demoClips });
      } catch {
        if (live) setState({ loading: false, video: null, clips: demoClips });
      }
    })();
    return () => { live = false; };
  }, [videoId]);
  return [state, setState] as const;
}

/** Captions for the selected clip; polls while a newly requested language is being written. */
function useVersions(clipId: string | undefined, demo: boolean, language: Language) {
  const [state, setState] = useState<{ pending: boolean; versions: ClipVersionDto[] }>({ pending: false, versions: [] });
  useEffect(() => {
    if (!clipId || demo) { setState({ pending: false, versions: [] }); return; }
    let live = true;
    let timer = 0;
    let tries = 0;
    setState({ pending: true, versions: [] });
    const load = async () => {
      try {
        const res = await api.versions(clipId, language);
        if (!live) return;
        setState(res);
        if (res.pending && ++tries < 45) timer = window.setTimeout(load, 2000);
      } catch { if (live) setState({ pending: false, versions: [] }); }
    };
    load();
    return () => { live = false; window.clearTimeout(timer); };
  }, [clipId, demo, language]);
  return [state, setState] as const;
}

function ClipPicker({ setScreen, demoLoading = false, videoId, onEdit }: { setScreen: (s: Screen) => void; demoLoading?: boolean; videoId: string | null; onEdit: (clipId: string | null) => void }) {
  const { me } = useMe();
  const [{ loading, video, clips }, setClipsState] = useClips(videoId);
  const [selected, setSelected] = useState<string | null>(null);
  const [languageLabel, setLanguageLabel] = useState('Hinglish');
  const [toast, setToast] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [slots, setSlots] = useState<Partial<Record<Platform, string>>>({});
  const lastSkipped = useRef<string | null>(null);

  useEffect(() => {
    if (video?.language && LANGUAGE_LABELS[video.language]) setLanguageLabel(LANGUAGE_LABELS[video.language]!);
  }, [video?.language]);

  const current = clips.find(c => c.id === selected) ?? clips[0];
  const language = LANGUAGE_CODES[languageLabel] ?? 'hinglish';
  const [versions, setVersions] = useVersions(current?.id, !!current?.demo, language);

  const setStatus = useCallback((id: string, status: UiClip['status']) => {
    setClipsState(s => ({ ...s, clips: s.clips.map(c => (c.id === id ? { ...c, status } : c)) }));
  }, [setClipsState]);

  // Optimistic: the card changes at once; the server call follows and is rolled back on failure.
  const act = async (clip: UiClip, action: 'approve' | 'skip' | 'restore', message: string) => {
    const before = clip.status;
    setStatus(clip.id, action === 'approve' ? 'approved' : action === 'skip' ? 'skipped' : 'suggested');
    if (action === 'skip') lastSkipped.current = clip.id;
    setToast(message);
    if (clip.demo) return;
    try { await api.clipAction(clip.id, action); } catch { setStatus(clip.id, before); setToast('Could not save that. Check your connection.'); }
  };
  const undo = () => {
    const id = lastSkipped.current;
    const clip = clips.find(c => c.id === id);
    if (clip) act(clip, 'restore', 'Skip undone');
  };

  useEffect(() => { if (me?.features.autoPosting && !clips[0]?.demo && clips.length) api.slots(['instagram', 'youtube', 'linkedin']).then(setSlots).catch(() => undefined); }, [clips]);

  if (demoLoading || loading) return <Skeleton type="clips" />;

  const shown = expanded ? clips : clips.slice(0, 3);
  const below = clips.length - 3;
  const isDemo = clips[0]?.demo;
  const demoCaptions = languageCaptions[languageLabel] ?? languageCaptions.Hinglish!;
  const cards = isDemo
    ? platformTimes.map((p, i) => ({ key: p.platform, item: { ...p, caption: demoCaptions[i] ?? '' }, save: undefined }))
    : versions.versions.filter(v => PLATFORM_ORDER[v.platform])
      .sort((a, b) => Object.keys(PLATFORM_ORDER).indexOf(a.platform) - Object.keys(PLATFORM_ORDER).indexOf(b.platform))
      .map(v => ({
      key: v.id,
      item: { platform: PLATFORM_ORDER[v.platform]!.label, time: !me?.features.autoPosting ? '' : slots[v.platform] ? fmtWhen(slots[v.platform]!, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '', caption: v.caption, hook: v.hook },
      save: async (caption: string) => {
        await api.saveCaption(v.id, caption);
        setVersions(s => ({ ...s, versions: s.versions.map(x => (x.id === v.id ? { ...x, caption } : x)) }));
        setToast('Caption saved');
      },
    }));
  const eyebrow = video ? `${video.title.toUpperCase()}${video.durationSeconds ? ` · ${Math.round(video.durationSeconds / 60)} MIN` : ''}` : 'EPISODE 42 · 48 MIN PODCAST · SAMPLE';

  return <div>
    <PageTitle eyebrow={eyebrow} title={<>{clips.length} clips found. Ranked for your audience, not for “virality”.</>} action={<Badge tone="blue"><Icon name="spark" size={14} /> {isDemo ? 'Sample clips' : 'Ranked with your history'}</Badge>} />
    <div className="picker-layout"><section className="clip-list">{shown.map(clip => clip.status === 'skipped' ? <div className="skipped-row" key={clip.id}><span>“{clip.title}” skipped</span><button onClick={() => act(clip, 'restore', 'Clip restored')}>Undo</button></div> : <ClipCard key={clip.id} clip={clip} selected={current?.id === clip.id} approved={clip.status === 'approved'} onSelect={() => setSelected(clip.id)} onApprove={() => act(clip, 'approve', 'Clip approved')} onSkip={() => act(clip, 'skip', 'Clip skipped')} onTrim={() => { onEdit(clip.demo ? null : clip.id); setScreen('editor'); }} />)}{!expanded && below > 0 && <button className="more-clips" onClick={() => setExpanded(true)}>+ {below} more clips <Icon name="chevron" size={16} /></button>}</section>
      <aside className="versions-panel">
        {video?.previewUrl && current?.start !== undefined && <video key={current.id} className="panel-preview" src={`${video.previewUrl}#t=${current.start},${current.end}`} poster={current.thumbnail} controls playsInline preload="none" />}
        <div className="panel-top"><div><p className="eyebrow">SELECTED CLIP</p><h2>One clip, a version for each platform</h2></div><LanguagePills selected={languageLabel} onSelect={setLanguageLabel} /></div>
        <div className="versions-list">{versions.pending && !isDemo ? <><div className="skeleton version-skeleton" /><div className="skeleton version-skeleton" /><div className="skeleton version-skeleton" /><p className="panel-helper">Writing captions in {languageLabel}…</p></> : cards.map(c => <PlatformVersionCard key={c.key} item={c.item} onSave={c.save} />)}</div>
        {me && !me.features.autoPosting && current && !isDemo
          ? <FinalVideo clipId={current.id} onApproved={() => setStatus(current.id, 'approved')} onError={setToast} />
          : <><Button variant="dark" className="full-button" onClick={() => (isDemo ? setToast('Upload a video to schedule real clips') : versions.versions.length ? setScheduling(true) : setToast(`Captions in ${languageLabel} are still being written`))}>Schedule this clip <Icon name="arrow" size={17} /></Button><p className="panel-helper"><Icon name="clock" size={15} /> Suggested times are common peak hours in India; you can change each one.</p></>}
      </aside></div>
    {scheduling && current && <ScheduleSheet country={me?.workspace.country ?? 'IN'} clip={current} language={language} captionPlatforms={versions.versions.map(v => v.platform)} onClose={() => setScheduling(false)} onScheduled={posts => { setScheduling(false); setStatus(current.id, 'approved'); setToast(`${posts.length} post${posts.length > 1 ? 's' : ''} scheduled`); }} />}
    {toast && <Toast message={toast} action={toast === 'Clip skipped' ? 'Undo' : toast.endsWith('scheduled') ? 'Open calendar' : undefined} onAction={toast === 'Clip skipped' ? undo : () => setScreen('publish')} onDismiss={() => setToast('')} />}
  </div>;
}

/** With automatic posting off: make the final video, then download it and post it with the copied caption. */
function FinalVideo({ clipId, onApproved, onError }: { clipId: string; onApproved: () => void; onError: (m: string) => void }) {
  const [state, setState] = useState<{ status: ClipDetailDto['renderStatus']; url: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const poll = useCallback(async () => {
    const d = await api.clip(clipId);
    setState({ status: d.renderStatus, url: d.renderUrl });
    return d.renderStatus;
  }, [clipId]);
  useEffect(() => {
    let stop = false;
    setState(null);
    const tick = async () => {
      const status = await poll().catch(() => null);
      if (!stop && (status === 'queued' || status === 'rendering')) window.setTimeout(tick, 2500);
    };
    tick();
    return () => { stop = true; };
  }, [poll]);
  const make = async () => {
    setBusy(true);
    try {
      await api.clipAction(clipId, 'approve');
      onApproved();
      for (let i = 0; i < 120; i++) {
        const status = await poll();
        if (status === 'ready' || status === 'failed') break;
        await new Promise(r => setTimeout(r, 2500));
      }
    } catch (e) { onError(e instanceof Error ? e.message : 'Could not make the video'); } finally { setBusy(false); }
  };
  const status = state?.status;
  return <div className="final-video">
    {status === 'ready' && state?.url
      ? <a className="btn btn-dark full-button" href={state.url} download>Download final video <Icon name="arrow" size={17} /></a>
      : <Button variant="dark" className="full-button" onClick={busy || status === 'queued' || status === 'rendering' ? undefined : make}>{busy || status === 'queued' || status === 'rendering' ? 'Making the final video…' : status === 'failed' ? 'Try making the video again' : 'Get the final video'}</Button>}
    <p className="panel-helper"><Icon name="check" size={15} /> 1080×1920 with your captions burned in. Copy each caption above and post the video yourself; automatic posting turns on soon.</p>
  </div>;
}

function DemoClipEditor({ setScreen }: { setScreen: (s: Screen) => void }) {
  const [tab, setTab] = useState('Captions');
  const [style, setStyle] = useState('Bold');
  const [hook, setHook] = useState(0);
  const [follow, setFollow] = useState(true);
  const [language, setLanguage] = useState('Hinglish');
  const [trimStart, setTrimStart] = useState(4);
  const [trimEnd, setTrimEnd] = useState(38);
  const editorCaptions: Record<string, string> = {
    English: 'ARE BRANDS UNDERPAYING YOU?',
    Hinglish: 'BRANDS AAPKO KAM PAY KAR RAHE HAIN?',
    'हिन्दी': 'क्या ब्रांड आपको कम पैसे दे रहे हैं?',
    Tamil: 'பிராண்டுகள் குறைவாக தருகிறார்களா?',
  };
  return <div><PageTitle eyebrow="EDIT CLIP · 1 OF 9" title="Kya aapko pata hai brands kitna pay karte hain?" action={<Button variant="secondary" onClick={() => setScreen('clips')}>Back to Clip Picker</Button>} />
    <div className="editor-layout"><section className="preview-area"><div className="phone-preview clip-1"><img src="/images/creator-1.webp" alt="" width={480} height={860} decoding="async" /><span className="phone-shade" /><div className={`caption-overlay ${style.toLowerCase()}`}>{editorCaptions[language]}</div><button className="preview-play" aria-label="Play preview"><Icon name="play" size={24} /></button><span className="preview-time">00:{String(trimStart).padStart(2, '0')} – 00:{String(trimEnd).padStart(2, '0')}</span></div><div className="timeline"><div className="timeline-film">{Array.from({ length: 12 }).map((_, i) => <span key={i} />)}</div><div className="trim-range"><input aria-label="Trim start" type="range" min="0" max="40" value={trimStart} onChange={e => setTrimStart(Math.min(Number(e.target.value), trimEnd - 2))} /><input aria-label="Trim end" type="range" min="2" max="42" value={trimEnd} onChange={e => setTrimEnd(Math.max(Number(e.target.value), trimStart + 2))} /></div><div className="transcript"><span>Kya aapko pata hai</span> <mark>brands kitna pay karte hain?</mark> Maine jab exact rate calculate kiya…</div></div></section>
      <aside className="editor-panel"><div className="tabs" role="tablist">{['Captions', 'Hook', 'Crop'].map(t => <button role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)} key={t}>{t}</button>)}</div>{tab === 'Captions' && <><p className="field-label">STYLE</p><div className="style-options">{['Bold', 'Minimal', 'Boxed'].map(s => <button className={style === s ? 'active' : ''} onClick={() => setStyle(s)} key={s}><span className={`caption-demo ${s.toLowerCase()}`}>Aa</span>{s}</button>)}</div><p className="field-label">LANGUAGE</p><LanguagePills selected={language} onSelect={setLanguage} /></>}{tab === 'Hook' && <><p className="field-label">CHOOSE AN OPENING HOOK</p><div className="radio-cards">{['Brands aapko kam pay kar rahe hain?', 'The rate math no creator teaches you', 'I tripled my brand rate with one formula'].map((h, i) => <button className={hook === i ? 'active' : ''} onClick={() => setHook(i)} key={h}><span className="radio" />{h}</button>)}<button className={hook === 3 ? 'active' : ''} onClick={() => setHook(3)}><span className="radio" />Write my own</button></div></>}{tab === 'Crop' && <div className="toggle-row"><div><strong>Auto-follow speaker</strong><p>Keep the active speaker centred in 9:16.</p></div><button className={`switch ${follow ? 'on' : ''}`} role="switch" aria-checked={follow} onClick={() => setFollow(!follow)} aria-label="Toggle auto-follow speaker"><span /></button></div>}<div className="editor-save"><Button className="full-button" onClick={() => setScreen('clips')}>Save changes</Button></div></aside></div>
  </div>;
}


const STYLE_LABELS = ['Bold', 'Minimal', 'Boxed'] as const;
const fmtTime = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

/** The real editor: trims by sentence or slider, previews captions and hook live, renders on save. */
function ClipEditor({ clipId, setScreen }: { clipId: string | null; setScreen: (s: Screen) => void }) {
  const [detail, setDetail] = useState<import('@spinoffly/shared').ClipDetailDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState('Captions');
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const [style, setStyle] = useState<'bold' | 'minimal' | 'boxed'>('bold');
  const [hook, setHook] = useState<string | null>(null);
  const [customHook, setCustomHook] = useState('');
  const [follow, setFollow] = useState(true);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'rendering' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!clipId) return;
    let live = true;
    api.clip(clipId).then(d => {
      if (!live) return;
      setDetail(d);
      setRange([d.startSeconds, d.endSeconds]);
      setStyle(d.edit.captionStyle ?? 'bold');
      setHook(d.edit.hook !== undefined ? d.edit.hook : d.hooks[0] ?? null);
      setFollow(d.edit.autoFollow ?? true);
      setNow(d.startSeconds);
      if (d.renderStatus === 'ready') setSaving('done');
    }).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [clipId]);

  if (!clipId || failed) return <DemoClipEditor setScreen={setScreen} />;
  if (!detail) return <Skeleton type="clips" />;

  const [start, end] = range;
  const duration = detail.videoDurationSeconds ?? detail.endSeconds + 20;
  const winStart = Math.max(0, detail.startSeconds - 20);
  const winEnd = Math.min(duration, detail.endSeconds + 20);
  const length = end - start;
  const tooShort = length < 5;
  const tooLong = length > 90;
  const pct = (t: number) => `${((t - winStart) / (winEnd - winStart)) * 100}%`;
  const spoken = detail.transcript.find(s => now >= s.start && now <= s.end)?.text ?? '';
  const showHook = hook && now - start < 3;

  const setStart = (v: number) => setRange(([, e]) => [Math.min(v, e - 5), e]);
  const setEnd = (v: number) => setRange(([s]) => [s, Math.max(v, s + 5)]);
  const togglePlay = () => {
    const el = video.current;
    if (!el) return;
    if (el.paused) { if (el.currentTime < start || el.currentTime >= end) el.currentTime = start; el.play(); } else el.pause();
  };
  const onTime = () => {
    const el = video.current;
    if (!el) return;
    if (el.currentTime >= end) { el.pause(); el.currentTime = start; }
    setNow(el.currentTime);
  };
  const pickSentence = (seg: { start: number; end: number }) => {
    if (seg.start < (start + end) / 2) setStart(seg.start); else setEnd(seg.end);
  };

  const save = async () => {
    setSaving('saving');
    setMessage('');
    try {
      await api.editClip(detail.id, { startSeconds: start, endSeconds: end, captionStyle: style, hook, autoFollow: follow });
      setSaving('rendering');
      for (let i = 0; i < 150; i++) {
        await new Promise(r => setTimeout(r, 2000));
        const d = await api.clip(detail.id);
        if (d.renderStatus === 'ready') { setDetail(d); setSaving('done'); return; }
        if (d.renderStatus === 'failed') { setSaving('error'); setMessage('The render failed. Try again in a minute.'); return; }
      }
      setSaving('error'); setMessage('Still rendering. Check back shortly.');
    } catch (err) {
      setSaving('error'); setMessage(err instanceof Error ? err.message : 'Could not save');
    }
  };

  return <div><PageTitle eyebrow={`EDIT CLIP · ${fmtTime(start)}–${fmtTime(end)} · ${length.toFixed(1)} s`} title={detail.title} action={<Button variant="secondary" onClick={() => setScreen('clips')}>Back to Clip Picker</Button>} />
    <div className="editor-layout"><section className="preview-area">
      <div className="phone-preview">
        {detail.previewUrl ? <video ref={video} src={detail.previewUrl} poster={detail.thumbnailUrl ?? undefined} style={{ objectPosition: `${(detail.cropPosition ?? 0.5) * 100}% 50%` }} playsInline preload="metadata" onTimeUpdate={onTime} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onLoadedMetadata={() => { if (video.current) video.current.currentTime = start; }} /> : detail.thumbnailUrl && <img src={detail.thumbnailUrl} alt="" />}
        {showHook && <div className="hook-overlay">{hook}</div>}
        {spoken && <div className={`caption-overlay live ${style}`}>{spoken.split(' ').slice(0, 3).join(' ')}</div>}
        <button className="preview-play" aria-label={playing ? 'Pause preview' : 'Play preview'} onClick={togglePlay}><Icon name={playing ? 'pause' : 'play'} size={24} /></button>
        <span className="preview-time">{fmtTime(Math.max(0, now - start))} / {fmtTime(length)}</span>
      </div>
      <div className="timeline">
        <div className="timeline-film">{Array.from({ length: 12 }).map((_, i) => <span key={i} />)}</div>
        <div className="trim-window" style={{ left: pct(start), width: `calc(${pct(end)} - ${pct(start)})` }} />
        <div className="trim-range">
          <input aria-label="Clip start" type="range" min={winStart} max={winEnd} step={0.1} value={start} onChange={e => setStart(Number(e.target.value))} />
          <input aria-label="Clip end" type="range" min={winStart} max={winEnd} step={0.1} value={end} onChange={e => setEnd(Number(e.target.value))} />
        </div>
        <p className={`trim-note ${tooShort || tooLong ? 'warn' : ''}`}>{tooShort ? 'Clips must be at least 5 seconds' : tooLong ? 'Clips can be at most 90 seconds' : 'Tap a sentence below to start or end the clip there.'}</p>
        <div className="transcript sentences">{detail.transcript.map(seg => <button key={seg.start} className={seg.start >= start - 0.3 && seg.end <= end + 0.3 ? 'in' : ''} onClick={() => pickSentence(seg)}>{seg.text}</button>)}</div>
      </div>
    </section>
      <aside className="editor-panel"><div className="tabs" role="tablist">{['Captions', 'Hook', 'Crop'].map(t => <button role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)} key={t}>{t}</button>)}</div>
        {tab === 'Captions' && <><p className="field-label">STYLE</p><div className="style-options">{STYLE_LABELS.map(label => { const v = label.toLowerCase() as typeof style; return <button className={style === v ? 'active' : ''} aria-pressed={style === v} onClick={() => setStyle(v)} key={label}><span className={`caption-demo ${v}`}>Aa</span>{label}</button>; })}</div><p className="helper">Captions follow the speech, word by word, in the language spoken.</p></>}
        {tab === 'Hook' && <><p className="field-label">OPENING HOOK · FIRST 3 SECONDS</p><div className="radio-cards">{detail.hooks.map(h => <button className={hook === h ? 'active' : ''} onClick={() => setHook(h)} key={h}><span className="radio" />{h}</button>)}<button className={hook !== null && !detail.hooks.includes(hook) ? 'active' : ''} onClick={() => setHook(customHook || ' ')}><span className="radio" /><input aria-label="Write your own hook" placeholder="Write my own" value={customHook} maxLength={80} onChange={e => { setCustomHook(e.target.value); setHook(e.target.value || ' '); }} /></button><button className={hook === null ? 'active' : ''} onClick={() => setHook(null)}><span className="radio" />No hook</button></div></>}
        {tab === 'Crop' && <div className="toggle-row"><div><strong>Follow the speaker</strong><p>Keeps the person talking in frame, cutting when they move.</p></div><button className={`switch ${follow ? 'on' : ''}`} role="switch" aria-checked={follow} onClick={() => setFollow(!follow)} aria-label="Follow the speaker"><span /></button></div>}
        <div className="editor-save">
          {saving === 'done' && detail.renderUrl && <a className="btn btn-secondary full-button render-link" href={detail.renderUrl} download><Icon name="arrow" size={17} /><span>Download final clip</span></a>}
          {saving === 'rendering' && <p className="render-status">Rendering 1080×1920 with captions…</p>}
          {saving === 'error' && <p className="render-status warn">{message}</p>}
          <Button className="full-button" onClick={save}>{saving === 'saving' ? 'Saving…' : saving === 'rendering' ? 'Rendering…' : saving === 'done' ? 'Save & re-render' : 'Save & render'}</Button>
        </div>
      </aside></div>
  </div>;
}

const calendarPosts = [
  { day: 0, platform: 'Instagram', time: '7:30 pm', title: 'Rates 3×', status: 'Posted' },
  { day: 1, platform: 'YouTube', time: '6:00 pm', title: 'Brand rate math', status: 'Scheduled' },
  { day: 2, platform: 'LinkedIn', time: '9:00 am', title: 'Price by guesswork', status: 'Draft' },
  { day: 3, platform: 'Instagram', time: '7:30 pm', title: 'Invoice story', status: 'Scheduled' },
  { day: 4, platform: 'YouTube', time: '6:00 pm', title: 'Client red flags', status: 'Scheduled' },
  { day: 5, platform: 'Instagram', time: '11:00 am', title: 'Creator setup', status: 'Failed' },
];

const statusTone = (s: string) => (s === 'Failed' ? 'orange' : s === 'Scheduled' ? 'blue' : s === 'Posted' ? 'dark' : 'neutral');

function DemoPublish({ setScreen, demoEmpty = false }: { setScreen: (screen: Screen) => void; demoEmpty?: boolean }) {
  const [view, setView] = useState('Calendar');
  const [selected, setSelected] = useState<typeof calendarPosts[number] | null>(null);
  const [toast, setToast] = useState('');
  const [week, setWeek] = useState(1);
  const [connected, setConnected] = useState(false);
  const weeks = ['November 30–December 6, 2026', 'December 7–13, 2026', 'December 14–20, 2026'];
  if (demoEmpty) return <div><PageTitle title="Publish" /><section className="empty-upload"><span className="empty-icon"><Icon name="calendar" size={28} /></span><h2>Your calendar is wide open</h2><p>Approve a clip and Spinoffly will suggest the best time to publish it.</p><Button onClick={() => setScreen('clips')}>Open Clip Picker</Button></section></div>;
  return <div><PageTitle eyebrow="7–13 DECEMBER 2026 · SAMPLE" title="Publish" description="Sample week. Start the API to see your own schedule." action={<div className="segmented">{['Calendar', 'List'].map(v => <button key={v} className={view === v ? 'active' : ''} aria-pressed={view === v} onClick={() => setView(v)}>{v}</button>)}</div>} />
    {!connected && <div className="disconnect-banner"><PlatformIcon platform="Instagram" /><div><strong>Reconnect Instagram to keep your scheduled posts going</strong><span>Your access expires in 3 days.</span></div><Button variant="secondary" onClick={() => { setConnected(true); setToast('Instagram connected'); }}>Reconnect</Button><button className="icon-button" aria-label="Dismiss" onClick={() => setConnected(true)}><Icon name="close" size={17} /></button></div>}
    {view === 'Calendar' ? <section className="calendar-card"><div className="calendar-toolbar"><Button variant="secondary" onClick={() => setWeek(1)}>Today</Button><div><button className="icon-button" aria-label="Previous week" onClick={() => setWeek(value => Math.max(0, value - 1))}><Icon name="chevron" size={17} /></button><h2>{weeks[week]}</h2><button className="icon-button next" aria-label="Next week" onClick={() => setWeek(value => Math.min(2, value + 1))}><Icon name="chevron" size={17} /></button></div><span>India Standard Time</span></div><div className="calendar-scroll"><div className="calendar-grid">{['Mon 7', 'Tue 8', 'Wed 9', 'Thu 10', 'Fri 11', 'Sat 12', 'Sun 13'].map((d, day) => <div className="calendar-day" key={d}><div className={day === 1 ? 'today' : ''}>{d.split(' ')[0]}<strong>{d.split(' ')[1]}</strong></div><div className="day-body">{calendarPosts.filter(p => p.day === day).map(post => <button className="calendar-post" key={post.title} onClick={() => setSelected(post)}><div><PlatformIcon platform={post.platform} /><span>{post.time}</span></div><strong>{post.title}</strong><Badge tone={statusTone(post.status)}>{post.status}</Badge></button>)}</div></div>)}</div></div></section>
      : <section className="card post-list">{calendarPosts.map(post => <button key={post.title} onClick={() => setSelected(post)}><PlatformIcon platform={post.platform} /><div><strong>{post.title}</strong><small>{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][post.day]} · {post.time}</small></div><Badge tone={statusTone(post.status)}>{post.status}</Badge><Icon name="chevron" size={17} /></button>)}</section>}
    {selected && <><div className="drawer-scrim" onClick={() => setSelected(null)} /><aside className="post-drawer" role="dialog" aria-modal="true" aria-label={selected.title}><div className="drawer-header"><div><p className="eyebrow">SCHEDULED POST</p><h2>{selected.title}</h2></div><button className="icon-button" aria-label="Close" onClick={() => setSelected(null)}><Icon name="close" /></button></div><VideoThumb wide duration="0:42" clip={2} /><div className="drawer-section"><p className="field-label">PLATFORM</p><div className="platform-line"><PlatformIcon platform={selected.platform} /><strong>{selected.platform}</strong></div></div><div className="drawer-section"><p className="field-label">CAPTION</p><textarea aria-label="Caption" defaultValue="Brands aapko kam pay kar rahe hain? Maine rates 3× kaise kiye, 40 sec mein." /></div><div className="drawer-section"><p className="field-label">DATE & TIME</p><div className="date-fields"><input aria-label="Date" defaultValue="08 Dec 2026" /><input aria-label="Time" defaultValue={selected.time} /></div></div><div className="drawer-actions"><Button onClick={() => { setToast('Post rescheduled'); setSelected(null); }}>Reschedule</Button><Button variant="secondary">Post now</Button><Button variant="danger" icon="trash">Delete</Button></div></aside></>}
    {toast && <Toast message={toast} onDismiss={() => setToast('')} />}</div>;
}

// ---------- Publishing (Phase 4) ----------

const IST = 'Asia/Kolkata';
const IST_MS = 330 * 60_000;
const PLATFORM_LABELS: Record<Platform, string> = { instagram: 'Instagram', youtube: 'YouTube', facebook: 'Facebook', linkedin: 'LinkedIn', x: 'X', tiktok: 'TikTok' };
const PLATFORM_FORMATS: Record<Platform, string> = { instagram: 'Instagram Reels', youtube: 'YouTube Shorts', facebook: 'Facebook Reels', linkedin: 'LinkedIn video', x: 'X video', tiktok: 'TikTok' };
const STATUS_LABELS: Record<PostDto['status'], string> = { draft: 'Draft', scheduled: 'Scheduled', publishing: 'Publishing', posted: 'Posted', failed: 'Failed' };

const fmtWhen = (iso: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) =>
  new Intl.DateTimeFormat('en-IN', { ...opts, timeZone: IST }).format(new Date(iso));
const fmtClock = (iso: string) => fmtWhen(iso, { hour: 'numeric', minute: '2-digit' });
/** A <input type="datetime-local"> value in IST, and back. */
const toInputIST = (iso: string) => new Date(new Date(iso).getTime() + IST_MS).toISOString().slice(0, 16);
const fromInputIST = (value: string) => new Date(`${value}:00+05:30`).toISOString();
const istDayKey = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
/** Monday 00:00 IST of the week containing `d`. */
function weekStartIST(d: Date): Date {
  const ist = new Date(d.getTime() + IST_MS);
  const midnight = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_MS;
  return new Date(midnight - ((ist.getUTCDay() + 6) % 7) * 86_400_000);
}

function useAccounts() {
  const [accounts, setAccounts] = useState<AccountsResponse | null>(null);
  useEffect(() => { api.accounts().then(setAccounts).catch(() => setAccounts(null)); }, []);
  return accounts;
}

function ScheduleSheet({ clip, language, captionPlatforms, country, onClose, onScheduled }: {
  clip: UiClip; language: Language; captionPlatforms: Platform[]; country: string; onClose: () => void; onScheduled: (posts: PostDto[]) => void;
}) {
  const accounts = useAccounts();
  // Facebook and TikTok reuse the Instagram caption, so they are offered whenever Instagram is.
  const offered = platformsFor(country).filter(p => captionPlatforms.includes(CAPTION_SOURCE[p]));
  const [rows, setRows] = useState<Partial<Record<Platform, { on: boolean; at: string }>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api.slots(offered).then(slots => setRows(Object.fromEntries(offered.map(p => [p, { on: CAPTION_SOURCE[p] === p, at: slots[p] ? toInputIST(slots[p]!) : '' }]))))
      .catch(() => setError('Could not load suggested times.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);
  const linked = new Set(accounts?.accounts.map(a => a.platform));
  const chosen = offered.filter(p => rows[p]?.on);
  const unlinked = chosen.filter(p => !linked.has(p));
  const submit = async () => {
    setBusy(true); setError('');
    try {
      const posts = await api.schedule({ clipId: clip.id, language, items: chosen.map(p => ({ platform: p, at: rows[p]!.at ? fromInputIST(rows[p]!.at) : 'auto' })) });
      onScheduled(posts);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not schedule'); } finally { setBusy(false); }
  };
  return <><div className="drawer-scrim" onClick={onClose} /><aside className="post-drawer schedule-sheet" role="dialog" aria-modal="true" aria-label="Schedule this clip">
    <div className="drawer-header"><div><p className="eyebrow">SCHEDULE · {LANGUAGE_LABELS[language]?.toUpperCase()} CAPTIONS</p><h2>{clip.title}</h2></div><button className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close" /></button></div>
    <div className="schedule-rows">{offered.map(p => { const row = rows[p]; return <div className={`schedule-pick ${row?.on ? 'on' : ''}`} key={p}>
      <label><input type="checkbox" checked={!!row?.on} onChange={e => setRows(r => ({ ...r, [p]: { at: r[p]?.at ?? '', on: e.target.checked } }))} /><PlatformIcon platform={PLATFORM_LABELS[p]} /><span><strong>{PLATFORM_FORMATS[p]}</strong>{accounts?.configured && !linked.has(p) && <small className="orange-text">Not connected</small>}{CAPTION_SOURCE[p] !== p && <small>Uses the {PLATFORM_LABELS[CAPTION_SOURCE[p]]} caption</small>}</span></label>
      <input type="datetime-local" aria-label={`${PLATFORM_LABELS[p]} time`} value={row?.at ?? ''} disabled={!row?.on} onChange={e => setRows(r => ({ ...r, [p]: { on: true, at: e.target.value } }))} />
    </div>; })}</div>
    <p className="panel-helper"><Icon name="clock" size={15} /> Suggested times are common peak hours in India (IST). They&apos;ll learn from your own results once analytics are connected.</p>
    {unlinked.length > 0 && <p className="render-status warn">Connect {unlinked.map(p => PLATFORM_LABELS[p]).join(', ')} in Settings before these times, or those posts will wait for you to retry.</p>}
    {clip.status !== 'approved' && <p className="panel-helper">Scheduling approves this clip and starts its final render.</p>}
    {error && <p className="render-status warn">{error}</p>}
    <Button className="full-button" onClick={submit}>{busy ? 'Scheduling…' : chosen.length === 0 ? 'Pick a platform' : `Schedule ${chosen.length} post${chosen.length > 1 ? 's' : ''}`}</Button>
  </aside></>;
}

function PostDrawer({ post, onClose, onChanged, onDeleted }: { post: PostDto; onClose: () => void; onChanged: (p: PostDto, message: string) => void; onDeleted: (id: string) => void }) {
  const editable = post.status === 'scheduled' || post.status === 'failed';
  const [caption, setCaption] = useState(post.caption);
  const [at, setAt] = useState(post.scheduledAt ? toInputIST(post.scheduledAt) : '');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { setCaption(post.caption); setAt(post.scheduledAt ? toInputIST(post.scheduledAt) : ''); setError(''); }, [post]);
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setError('');
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong'); } finally { setBusy(''); }
  };
  const changedTime = post.scheduledAt && at && fromInputIST(at) !== new Date(post.scheduledAt).toISOString();
  const save = () => run('save', async () => {
    const updated = await api.updatePost(post.id, { ...(caption !== post.caption ? { caption } : {}), ...(changedTime || post.status === 'failed' ? { at: fromInputIST(at) } : {}) });
    onChanged(updated, post.status === 'failed' ? 'Post rescheduled' : changedTime ? 'Post rescheduled' : 'Caption saved');
  });
  const now = () => run('now', async () => onChanged(await api.updatePost(post.id, { at: 'now', ...(caption !== post.caption ? { caption } : {}) }), 'Posting now'));
  const remove = () => run('delete', async () => { await api.deletePost(post.id); onDeleted(post.id); });
  const nothingChanged = caption === post.caption && !changedTime && post.status !== 'failed';
  return <><div className="drawer-scrim" onClick={onClose} /><aside className="post-drawer" role="dialog" aria-modal="true" aria-label={post.title}>
    <div className="drawer-header"><div><p className="eyebrow">{STATUS_LABELS[post.status].toUpperCase()} POST</p><h2>{post.title}</h2></div><button className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close" /></button></div>
    <VideoThumb wide src={post.thumbnailUrl ?? undefined} duration={fmtDuration(post.durationSeconds)} />
    <div className="drawer-section"><p className="field-label">PLATFORM</p><div className="platform-line"><PlatformIcon platform={PLATFORM_LABELS[post.platform]} /><strong>{PLATFORM_FORMATS[post.platform]}</strong><Badge tone={statusTone(STATUS_LABELS[post.status])}>{STATUS_LABELS[post.status]}</Badge></div></div>
    {post.status === 'failed' && post.error && <p className="render-status warn">{post.error}</p>}
    {editable && post.renderStatus !== 'ready' && <p className="panel-helper">The final video is still rendering. The post waits for it, then goes out.</p>}
    <div className="drawer-section"><p className="field-label">CAPTION</p><textarea aria-label="Caption" value={caption} maxLength={2200} readOnly={!editable} onChange={e => setCaption(e.target.value)} /></div>
    <div className="drawer-section"><p className="field-label">{post.status === 'posted' ? 'POSTED' : 'DATE & TIME (IST)'}</p>{post.status === 'posted' && post.postedAt ? <p>{fmtWhen(post.postedAt)}</p> : <input className="date-input" type="datetime-local" aria-label="Date and time" value={at} disabled={!editable} onChange={e => setAt(e.target.value)} />}</div>
    {error && <p className="render-status warn">{error}</p>}
    <div className="drawer-actions">
      {post.status === 'posted' && (post.postUrl ? <a className="btn btn-primary full-button" href={post.postUrl} target="_blank" rel="noreferrer">View on {PLATFORM_LABELS[post.platform]}</a> : <p className="panel-helper">Live on {PLATFORM_LABELS[post.platform]}. The link appears once the platform finishes processing.</p>)}
      {post.status === 'publishing' && <p className="panel-helper">Sending to {PLATFORM_LABELS[post.platform]}…</p>}
      {editable && <><Button onClick={nothingChanged ? undefined : save} className={nothingChanged ? 'is-disabled' : ''}>{busy === 'save' ? 'Saving…' : post.status === 'failed' ? 'Retry at this time' : 'Save changes'}</Button><Button variant="secondary" onClick={now}>{busy === 'now' ? 'Posting…' : post.status === 'failed' ? 'Retry now' : 'Post now'}</Button><Button variant="danger" icon="trash" onClick={remove}>{busy === 'delete' ? 'Deleting…' : 'Delete post'}</Button></>}
    </div>
  </aside></>;
}

function Publish({ setScreen, demoEmpty = false }: { setScreen: (screen: Screen) => void; demoEmpty?: boolean }) {
  const { me } = useMe();
  if (me && !me.features.autoPosting && !demoEmpty) return <ComingSoon title="Publish" heading="Automatic posting is switched off for now" body="Get each final video from the Clip Picker, copy the caption written for each platform, and post it yourself. Scheduling to YouTube Shorts, Instagram and Facebook Reels, LinkedIn and X from this calendar turns on soon." />;
  return <LivePublish setScreen={setScreen} demoEmpty={demoEmpty} />;
}

function LivePublish({ setScreen, demoEmpty = false }: { setScreen: (screen: Screen) => void; demoEmpty?: boolean }) {
  const [view, setView] = useState('Calendar');
  const [week, setWeek] = useState(() => weekStartIST(new Date()));
  const [posts, setPosts] = useState<PostDto[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [toast, setToast] = useState('');
  const accounts = useAccounts();
  const weekEnd = new Date(week.getTime() + 7 * 86_400_000);

  const load = useCallback(async () => {
    try { setPosts(await api.posts(week, new Date(week.getTime() + 7 * 86_400_000))); setOffline(false); } catch { setOffline(true); }
  }, [week]);
  useEffect(() => { setPosts(null); load(); const timer = window.setInterval(load, 20_000); return () => window.clearInterval(timer); }, [load]);

  if (demoEmpty || offline) return <DemoPublish setScreen={setScreen} demoEmpty={demoEmpty} />;
  if (posts === null) return <div><PageTitle title="Publish" /><div className="skeleton version-skeleton" /></div>;

  const days = Array.from({ length: 7 }, (_, i) => new Date(week.getTime() + i * 86_400_000));
  const today = istDayKey(new Date());
  const byDay = new Map<string, PostDto[]>();
  for (const p of posts) if (p.scheduledAt) byDay.set(istDayKey(new Date(p.scheduledAt)), [...(byDay.get(istDayKey(new Date(p.scheduledAt))) ?? []), p]);
  const platforms = new Set(posts.map(p => p.platform));
  const linked = new Set(accounts?.accounts.map(a => a.platform));
  const waiting = [...new Set(posts.filter(p => p.status === 'scheduled').map(p => p.platform))].filter(p => !linked.has(p));
  const current = posts.find(p => p.id === selected) ?? null;
  const range = `${fmtWhen(week.toISOString(), { day: 'numeric', month: 'long' })} – ${fmtWhen(new Date(weekEnd.getTime() - 1).toISOString(), { day: 'numeric', month: 'long', year: 'numeric' })}`;
  const summary = posts.length === 0 ? 'Nothing scheduled this week. Schedule clips from the Clip Picker.' : `${posts.length} post${posts.length > 1 ? 's' : ''} across ${platforms.size} platform${platforms.size > 1 ? 's' : ''} this week.`;
  const replace = (p: PostDto, message: string) => { setPosts(list => (list ?? []).map(x => (x.id === p.id ? p : x))); setToast(message); setSelected(null); };

  return <div><PageTitle eyebrow={range.toUpperCase()} title="Publish" description={summary} action={<div className="segmented">{['Calendar', 'List'].map(v => <button key={v} className={view === v ? 'active' : ''} aria-pressed={view === v} onClick={() => setView(v)}>{v}</button>)}</div>} />
    {accounts && waiting.length > 0 && <div className="disconnect-banner"><PlatformIcon platform={PLATFORM_LABELS[waiting[0]!]} /><div><strong>Connect {waiting.map(p => PLATFORM_LABELS[p]).join(', ')} so these posts can go out</strong><span>{accounts.configured ? 'Posts to accounts that aren’t linked will fail and wait for a retry.' : 'Account linking turns on once posting is set up on the server.'}</span></div><Button variant="secondary" onClick={() => setScreen('settings')}>Open Settings</Button></div>}
    {view === 'Calendar' ? <section className="calendar-card"><div className="calendar-toolbar"><Button variant="secondary" onClick={() => setWeek(weekStartIST(new Date()))}>Today</Button><div><button className="icon-button" aria-label="Previous week" onClick={() => setWeek(w => new Date(w.getTime() - 7 * 86_400_000))}><Icon name="chevron" size={17} /></button><h2>{range}</h2><button className="icon-button next" aria-label="Next week" onClick={() => setWeek(w => new Date(w.getTime() + 7 * 86_400_000))}><Icon name="chevron" size={17} /></button></div><span>India Standard Time</span></div>
      <div className="calendar-scroll"><div className="calendar-grid">{days.map(d => { const key = istDayKey(d); return <div className="calendar-day" key={key}><div className={key === today ? 'today' : ''}>{fmtWhen(d.toISOString(), { weekday: 'short' })}<strong>{fmtWhen(d.toISOString(), { day: 'numeric' })}</strong></div><div className="day-body">{(byDay.get(key) ?? []).map(post => <button className="calendar-post" key={post.id} onClick={() => setSelected(post.id)}><div><PlatformIcon platform={PLATFORM_LABELS[post.platform]} /><span>{fmtClock(post.scheduledAt!)}</span></div><strong>{post.title}</strong><Badge tone={statusTone(STATUS_LABELS[post.status])}>{STATUS_LABELS[post.status]}</Badge></button>)}</div></div>; })}</div></div></section>
      : <section className="card post-list">{posts.length === 0 ? <p className="panel-helper">Nothing scheduled this week.</p> : posts.map(post => <button key={post.id} onClick={() => setSelected(post.id)}><PlatformIcon platform={PLATFORM_LABELS[post.platform]} /><div><strong>{post.title}</strong><small>{post.scheduledAt ? fmtWhen(post.scheduledAt) : ''}</small></div><Badge tone={statusTone(STATUS_LABELS[post.status])}>{STATUS_LABELS[post.status]}</Badge><Icon name="chevron" size={17} /></button>)}</section>}
    {current && <PostDrawer post={current} onClose={() => setSelected(null)} onChanged={replace} onDeleted={id => { setPosts(list => (list ?? []).filter(x => x.id !== id)); setSelected(null); setToast('Post deleted'); }} />}
    {toast && <Toast message={toast} onDismiss={() => setToast('')} />}</div>;
}

function ConnectedAccounts({ notify, country }: { notify: (message: string) => void; country: string }) {
  const accounts = useAccounts();
  const [busy, setBusy] = useState(false);
  const connect = async () => {
    setBusy(true);
    try { window.location.href = (await api.connectAccounts()).url; } catch (e) { notify(e instanceof Error ? e.message : 'Could not open account linking'); setBusy(false); }
  };
  if (!accounts) return null;
  const byPlatform = new Map(accounts.accounts.map(a => [a.platform, a]));
  return <section className="card account-list">
    {!accounts.configured && <p className="panel-helper account-note">Account linking turns on once posting is set up on the server. Until then you can still schedule; posts wait until accounts are connected.</p>}
    {platformsFor(country).map(p => { const a = byPlatform.get(p); return <div key={p}><PlatformIcon platform={PLATFORM_LABELS[p]} /><div><strong>{PLATFORM_FORMATS[p]}</strong><small>{a ? (a.profileUrl ? <a href={a.profileUrl} target="_blank" rel="noreferrer">@{a.handle}</a> : `@${a.handle}`) : 'Not connected'}</small></div>{a ? <Badge tone="blue"><Icon name="check" size={14} /> Connected</Badge> : <Button variant="secondary" onClick={accounts.configured ? connect : undefined} className={accounts.configured ? '' : 'is-disabled'}>{busy ? 'Opening…' : 'Connect'}</Button>}</div>; })}
    {accounts.configured && accounts.accounts.length > 0 && <div><span /><div><small>Add or remove accounts on the linking page.</small></div><Button variant="secondary" onClick={connect}>Manage</Button></div>}
  </section>;
}

function InsightCard({ tag, tone, title, children, onOpen }: { tag: string; tone: 'blue' | 'orange'; title: string; children: ReactNode; onOpen: () => void }) {
  return <article className="insight-card"><Badge tone={tone}>{tag}</Badge><h3>{title}</h3><p>{children}</p><button className="text-link" onClick={onOpen}>See the clips <Icon name="arrow" size={15} /></button></article>;
}

function Debrief({ setScreen, demoState = 'full' }: { setScreen: (s: Screen) => void; demoState?: 'full' | 'empty' | 'loading' }) {
  const { me } = useMe();
  const [rulesOpen, setRulesOpen] = useState(false);
  if (me && demoState === 'full') return <ComingSoon title="Weekly debrief" heading="Your results, every Monday" body="Once YouTube and Instagram approve read access, Spinoffly will show which clips held viewers, what to post more of, and how its ranking learns from your results. Until then, ranking learns from the clips you approve and skip." />;
  if (demoState === 'loading') return <Skeleton type="debrief" />;
  if (demoState === 'empty') return <div><PageTitle title="Weekly debrief" /><section className="empty-upload"><span className="empty-icon"><Icon name="chart" size={28} /></span><h2>Your first debrief is taking shape</h2><p>Post a few clips and your first debrief arrives next Monday.</p><Button onClick={() => setScreen('clips')}>Review your clips</Button></section></div>;
  return <div><PageTitle eyebrow={<>WEEKLY DEBRIEF · 7–13 DEC <span className="best-week">Best week this month</span></>} title={<><span className="headline-highlight">Question hooks won</span> this week. Spinoffly is picking more of them.</>} action={<Badge tone="orange">Coming soon after launch</Badge>} />
    <div className="stats-grid"><StatTile label="CLIPS POSTED" value="14" sub="from 2 long videos" /><StatTile label="TOTAL SHORT-FORM VIEWS" value="212K" sub="+38% vs last week" positive /><StatTile label="BEST PLATFORM" value="Reels" sub="54% of all views" /><StatTile label="PICKER ACCURACY" value="71%" sub="of approvals beat median" /></div>
    <SectionHeading title="What worked, and why" /><div className="insight-grid"><InsightCard onOpen={() => setScreen('clips')} tag="HOOK" tone="blue" title="Opening on a question kept 2.1× more viewers past 3 seconds">Direct questions gave viewers a reason to stay. Spinoffly will prioritise questions already appearing in your comments.</InsightCard><InsightCard onOpen={() => setScreen('clips')} tag="LANGUAGE" tone="orange" title="Hinglish captions beat English on Reels, not on Shorts">Keep Hinglish for Reels. Your Shorts audience retained 18% longer with clean English captions.</InsightCard><InsightCard onOpen={() => setScreen('clips')} tag="TOPIC" tone="blue" title="Anything about pricing outperformed everything else">Brand-rate and invoice clips earned 3.4× more saves than your weekly baseline.</InsightCard></div>
    <SectionHeading title="Same clip, different platforms" /><section className="table-card"><div className="table-intro"><p>Views in the first 72 hours</p><Badge>Winner shown in bold</Badge></div><div className="table-scroll"><table><thead><tr><th>Clip</th><th>YouTube Shorts</th><th>Instagram Reels</th><th>LinkedIn</th><th>Spinoffly&apos;s read</th></tr></thead><tbody><tr><td>Why I raised my rates 3×</td><td>18.4K</td><td><strong>41.2K</strong></td><td>9.7K</td><td>Question hook + Hinglish captions</td></tr><tr><td>The client who never paid</td><td><strong>22.9K</strong></td><td>6.1K</td><td>11.3K</td><td>Story clips do better on Shorts</td></tr><tr><td>My 4-tool setup</td><td>3.2K</td><td>2.8K</td><td>2.1K</td><td className="orange-text">Flat everywhere: Spinoffly will rank list-style clips lower</td></tr></tbody></table></div></section>
    <section className="dark-cta"><div><p className="eyebrow">NEXT WEEK&apos;S PICKER</p><h2>What changes in your Clip Picker next week</h2><p>Prioritise question hooks and pricing topics. Prefer Hinglish on Reels, English on Shorts. Rank list-style clips lower.</p></div><div><Button variant="light" onClick={() => setScreen('clips')}>Apply and open Clip Picker</Button><Button variant="dark" onClick={() => setRulesOpen(true)}>Review changes</Button></div></section>
    {rulesOpen && <><button className="modal-scrim" aria-label="Close picker rules" onClick={() => setRulesOpen(false)} /><section className="rules-modal" role="dialog" aria-modal="true" aria-labelledby="rules-title"><div className="drawer-header"><div><p className="eyebrow">NEXT WEEK</p><h2 id="rules-title">Picker rules</h2></div><button className="icon-button" aria-label="Close" onClick={() => setRulesOpen(false)}><Icon name="close" /></button></div><ul><li><Icon name="check" size={17} /> Prioritise question hooks from audience comments</li><li><Icon name="check" size={17} /> Rank pricing and brand-deal topics higher</li><li><Icon name="check" size={17} /> Use Hinglish for Reels and English for Shorts</li><li><Icon name="arrow" size={17} /> Rank list-style clips lower</li></ul><Button className="full-button" onClick={() => { setRulesOpen(false); setScreen('clips'); }}>Apply changes</Button></section></>}
  </div>;
}

function Ideas({ setScreen }: { setScreen: (screen: Screen) => void }) {
  const { me } = useMe();
  if (me) return <ComingSoon title="Ideas" heading="Video ideas from your comments" body="Spinoffly will group the questions your audience keeps asking into ideas for your next long video. This needs read access to your comments, which comes with the Debrief." />;
  const items = [
    ['How much should I charge a brand for one Reel?', '47', 'Brand deal pricing'],
    ['How do you follow up on an unpaid invoice?', '31', 'Freelance payments'],
    ['Which camera is enough for a new creator?', '22', 'Beginner creator setup'],
    ['Do Indian brands pay extra for usage rights?', '18', 'Usage rights'],
  ];
  return <div><PageTitle eyebrow="AUDIENCE SIGNALS" title="Ideas your audience already asked for" description="Pulled from the comments on your connected channels." />
    <div className="ideas-layout"><section><SectionHeading title="Asked in your comments" /><div className="card idea-list">{items.map(([q, count, topic]) => <article key={q}><div className="question-count"><strong>{count}</strong><span>times asked</span></div><div><Badge tone="blue">{topic}</Badge><h3>{q}</h3></div><Button variant="secondary" onClick={() => setScreen('upload')}>Plan a video</Button></article>)}</div></section><aside className="card patterns"><p className="eyebrow">YOUR WINNING PATTERNS</p><h2>Build around what already works</h2><div className="pattern-chips"><span>Question hooks</span><span>Pricing</span><span>Story clips</span><span>Hinglish on Reels</span></div><p>These patterns come from your last 30 posts—not generic creator benchmarks.</p></aside></div>
  </div>;
}

function Settings({ openDemo }: { openDemo: (screen: Screen, state: string) => void }) {
  const { me, refresh } = useMe();
  const [language, setLanguage] = useState('Hinglish');
  const [toast, setToast] = useState('');
  useEffect(() => { if (me) setLanguage(LANGUAGE_LABELS[me.workspace.defaultLanguage] ?? 'Hinglish'); }, [me]);
  const chooseLanguage = async (label: string) => {
    setLanguage(label);
    if (!me) return;
    try { await api.updateWorkspace({ defaultLanguage: LANGUAGE_CODES[label] }); refresh(); setToast('Default language saved'); } catch { setToast('Could not save'); }
  };
  const usage = me?.usage;
  const planLine = !usage ? null : usage.plan === 'none' ? 'No plan yet. Your first video is ₹99 (up to 30 min); Creator is ₹999 a month for 4 hours.'
    : usage.plan === 'trial' ? `Try it: one video up to 30 min${usage.trialUsed ? ' (used)' : ''}.`
    : `${PLANS[usage.plan].label}: ${formatMinutes(usage.usedMinutes)} of ${formatMinutes(usage.limitMinutes)} used this month${usage.resetsAt ? `, resets ${new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' }).format(new Date(usage.resetsAt))}` : ''}.`;
  return <div><PageTitle title="Settings & billing" description="Manage your accounts, defaults, and plan." />
    <SectionHeading title="Connected accounts" />{me && !me.features.autoPosting ? <section className="card coming-soon"><p>Linking your accounts turns on with automatic posting. For now, download each final video from the Clip Picker and post it with the caption Spinoffly wrote.</p></section> : <ConnectedAccounts notify={setToast} country={me?.workspace.country ?? 'IN'} />}
    <SectionHeading title="Voice & language" /><section className="card settings-section"><div><strong>Default caption language</strong><p>Spinoffly can still suggest a different language when your results support it.</p></div><LanguagePills selected={language} onSelect={chooseLanguage} /></section>
    <SectionHeading title="Plan" />{planLine && <p className="usage-line">{planLine}</p>}
    <div className="plans">{(['trial', 'creator', 'pro', 'agency'] as const).map(id => {
      const plan = PLANS[id]; const current = usage?.plan === id; const onSale = plan.seats === 1;
      return <article className={`plan-card ${current ? 'popular' : ''}`} key={id}>{current && <span className="popular-badge">CURRENT PLAN</span>}<h3>{plan.label}</h3>
        <p className="plan-price">₹{plan.priceInr!.toLocaleString('en-IN')}<span>{plan.oneTime ? ' once' : '/mo'}</span></p>
        <p>{plan.oneTime ? `1 video up to ${plan.maxVideoMinutes} min` : `${formatMinutes(plan.monthlyMinutes)} of video a month · videos up to ${formatMinutes(plan.maxVideoMinutes)}`} · {plan.seats === 1 ? '1 creator' : `${plan.seats} creators`}</p>
        <div className="plan-rule"><Icon name="check" size={16} /> Final videos, extra languages and edits included, within fair use.</div>
        <Button variant={current ? 'primary' : 'secondary'} className="is-disabled">{current ? 'Current plan' : onSale ? 'Set up by hand in the beta' : 'Opens with team seats'}</Button></article>; })}</div>
    <SectionHeading title="Danger zone" /><section className="card danger-zone"><div><strong>Delete account</strong><p>Permanently remove your projects, clips, and connected accounts.</p></div><Button variant="danger">Delete account</Button></section>
    <SectionHeading title="Demo states" /><details className="demo-menu"><summary>Demo states</summary><div><button onClick={() => openDemo('dashboard', 'empty')}>Preview new-user empty state</button><button onClick={() => openDemo('clips', 'loading')}>Preview loading skeleton · Clip Picker</button><button onClick={() => openDemo('publish', 'empty')}>Preview empty state · Publish</button><button onClick={() => openDemo('debrief', 'loading')}>Preview loading skeleton · Debrief</button><button onClick={() => openDemo('debrief', 'empty')}>Preview empty state · Debrief</button></div></details>
    {toast && <Toast message={toast} onDismiss={() => setToast('')} />}
  </div>;
}

export default function SpinofflyApp() {
  // 'loading' until /v1/me answers; 'signed-out' on 401; 'sample' when the API is unreachable.
  const [session, setSession] = useState<'loading' | 'signed-in' | 'signed-out' | 'sample'>('loading');
  const [me, setMe] = useState<MeDto | null>(null);
  const refreshMe = useCallback(() => {
    api.me().then(m => { setMe(m); setSession('signed-in'); }).catch(e => setSession(e instanceof ApiError && e.status === 401 ? 'signed-out' : 'sample'));
  }, []);
  useEffect(() => { refreshMe(); }, [refreshMe]);
  if (session === 'loading') return <div className="app-shell" aria-busy="true" />;
  if (session === 'signed-out') return <SignIn />;
  return <MeContext.Provider value={{ me, refresh: refreshMe }}><AppShell /></MeContext.Provider>;
}

function AppShell() {
  const { me } = useMe();
  // Signed in: the dashboard. Sample mode (no API): the onboarding tour.
  const [screen, setScreen] = useState<Screen>(me ? 'dashboard' : 'onboarding');
  const [globalToast, setGlobalToast] = useState('');
  const [demoState, setDemoState] = useState('');
  const [videoId, setVideoId] = useState<string | null>(null);
  const [editClipId, setEditClipId] = useState<string | null>(null);
  useEffect(() => {
    setVideoId(recallVideo());
    // Back from the posting service's account-linking page.
    const url = new URL(window.location.href);
    if (url.searchParams.has('connected')) {
      url.searchParams.delete('connected');
      window.history.replaceState(null, '', url.toString());
      setScreen('settings');
      setGlobalToast('Accounts updated');
    }
  }, []);
  const onVideo = (id: string) => { rememberVideo(id); setVideoId(id); };
  const navigate = (destination: Screen) => { setDemoState(''); setScreen(destination); };
  const openDemo = (destination: Screen, state: string) => { setDemoState(state); setScreen(destination); };
  const content: Record<Screen, ReactNode> = {
    dashboard: <Dashboard setScreen={navigate} demoEmpty={demoState === 'empty'} onOpenVideo={onVideo} />,
    onboarding: <Onboarding setScreen={navigate} />,
    upload: <Upload setScreen={navigate} notify={setGlobalToast} onVideo={onVideo} />,
    clips: <ClipPicker setScreen={navigate} demoLoading={demoState === 'loading'} videoId={videoId} onEdit={setEditClipId} />,
    editor: <ClipEditor clipId={editClipId} setScreen={navigate} />,
    publish: <Publish setScreen={navigate} demoEmpty={demoState === 'empty'} />,
    debrief: <Debrief setScreen={navigate} demoState={demoState === 'loading' ? 'loading' : demoState === 'empty' ? 'empty' : 'full'} />,
    ideas: <Ideas setScreen={navigate} />,
    settings: <Settings openDemo={openDemo} />,
  };
  return <div className="app-shell"><Sidebar screen={screen} setScreen={navigate} /><main className="main-content"><div className="content-wrap">{content[screen]}</div></main>{globalToast && <Toast message={globalToast} onDismiss={() => setGlobalToast('')} />}</div>;
}
