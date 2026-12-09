import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  AtSign,
  Building2,
  CarFront,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  Phone,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { AccountType, AuthFlowError, useAuth } from '../context/AuthContext';
import { firebaseProjectId } from '../lib/firebase';
import { useToast } from './Toast';
import { SlotixLogo } from './ui/SlotixUI';

interface AuthModalProps {
  onClose: () => void;
  initialMode?: 'signin' | 'register';
  /**
   * Renders as the app's sign-in screen rather than a dismissible dialog: it is
   * the only thing on screen, so there is no close control and the backdrop,
   * Escape key and post-login close callback cannot leave the page blank.
   */
  standalone?: boolean;
}

/** The three kinds of people who sign in, and what each one can reach. */
const ACCOUNT_TYPES: {
  id: AccountType;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  hint: string;
}[] = [
  {
    id: 'customer',
    label: 'Customer',
    icon: CarFront,
    hint: 'Book slots, pay and see only your own bookings, vehicles and payments.',
  },
  {
    id: 'manager',
    label: 'Manager',
    icon: Building2,
    hint: 'Manage customers and the facilities assigned to you; admin features stay locked.',
  },
  {
    id: 'admin',
    label: 'Admin',
    icon: ShieldCheck,
    hint: 'Full platform access: customers, managers, infrastructure and security logs.',
  },
];

export function AuthModal({ onClose, initialMode = 'signin', standalone = false }: AuthModalProps) {
  const { signInWithGoogle, signInWithEmail, registerWithEmail, localAuthEnabled } = useAuth();
  const { notify } = useToast();

  const [mode, setMode] = useState<'signin' | 'register'>(initialMode);
  const [accountType, setAccountType] = useState<AccountType>('customer');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Set when Firebase reports a project-level block that only the Firebase
  // console can clear: the Email/Password provider being off, or this origin
  // missing from Authentication → Settings → Authorized domains.
  const [guidance, setGuidance] = useState<'provider' | 'domain' | null>(null);
  const passwordDisabled = guidance === 'provider';
  const selectedAccountType =
    ACCOUNT_TYPES.find((type) => type.id === accountType) ?? ACCOUNT_TYPES[0];
  const accountTypeLabel = selectedAccountType.label;
  const accountTypeHint = selectedAccountType.hint;

  // Chrome can autofill a saved password into a freshly rendered sign-in form, which
  // makes it look like the app ships a ready-made password. The field is meant to
  // start empty, so drop anything the browser injected while the field is untouched.
  useEffect(() => {
    const input = passwordInputRef.current;
    if (input && input.value && !password) input.value = '';
  }, [mode, password]);

  useEffect(() => {
    if (standalone) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, standalone]);

  const handleGoogle = async () => {
    setErrorMsg(null);
    setGoogleBusy(true);
    try {
      await signInWithGoogle();
      notify('Signed in to Slotix AI.', 'success');
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to complete Google sign-in.');
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      if (mode === 'signin') {
        await signInWithEmail(email, password, accountType);
        notify('Welcome back to Slotix AI.', 'success');
      } else {
        if (fullName.trim().length < 2) {
          setErrorMsg('Please enter your full name.');
          setSubmitting(false);
          return;
        }
        await registerWithEmail({ fullName, username, email, password, phone, accountType });
        notify('Account created and signed in.', 'success');
      }
      onClose();
    } catch (err) {
      const code = (err as AuthFlowError)?.firebaseCode;
      if (code === 'auth/operation-not-allowed') setGuidance('provider');
      if (code === 'auth/unauthorized-domain') setGuidance('domain');
      setErrorMsg(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      onClick={(e) => {
        if (!standalone && e.target === e.currentTarget) onClose();
      }}
      className={`fixed inset-0 z-50 flex items-center justify-center bg-[#0B1215]/80 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto ${
        standalone ? 'lg:p-8' : ''
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div
        className={
          standalone
            ? 'my-auto grid w-full max-w-5xl gap-4 lg:grid-cols-[1.02fr_1fr] lg:items-stretch'
            : 'contents'
        }
      >
      {standalone && (
        <aside className="relative hidden overflow-hidden rounded-2xl border border-white/[0.07] bg-[#111A1E] p-8 lg:flex lg:flex-col">
          <div className="flex items-center gap-2.5">
            <SlotixLogo className="h-9 w-9" />
            <span className="text-base font-bold tracking-tight text-[#F2F6F8]">
              Slotix <span className="text-[#1CD4C6]">AI</span>
            </span>
          </div>

          <div className="mt-14 max-w-sm">
            <div className="obs-label">Parking operations platform</div>
            <h1 className="obs-display mt-3 text-[30px] font-bold leading-[1.15] text-[#F2F6F8]">
              Every bay, plate and gate in one calm control room.
            </h1>
            <p className="mt-3 text-[12.5px] leading-relaxed text-[#8B9BA3]">
              Live ANPR reads, occupancy and revenue update as they happen. No reload, no guesswork.
            </p>
          </div>

          <div className="mt-10 space-y-3 border-t border-white/[0.07] pt-6">
            {[
              { icon: CarFront, label: 'Live occupancy', note: 'Bay level, updated every 2 s' },
              { icon: Building2, label: 'Assigned facilities', note: 'Scoped to your own sites' },
              { icon: ShieldCheck, label: 'ANPR telemetry', note: 'Plate reads with confidence' },
            ].map((row) => (
              <div key={row.label} className="flex items-start gap-3">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-[#162228] text-[#1CD4C6]">
                  <row.icon className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[#DCE6E9]">{row.label}</div>
                  <div className="text-[11px] text-[#5C6D75]">{row.note}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-auto pt-8 text-[10.5px] tracking-[0.06em] text-[#5C6D75]">
            ANPR · OCCUPANCY · REVENUE · ACCESS
          </div>
        </aside>
      )}

      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 6 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className={`slotix-auth-card w-full my-auto rounded-2xl bg-[#111A1E] border border-white/[0.07] shadow-[0_40px_120px_-50px_rgba(0,0,0,0.95)] ${
          standalone ? 'mx-auto max-w-md' : 'max-w-md'
        }`}
      >
        {/* Header */}
        <div className="px-5 sm:px-6 pt-5 pb-4 border-b border-[#222A2E] flex items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <SlotixLogo className="w-9 h-9 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <h2 id="auth-modal-title" className="text-base sm:text-lg font-bold text-[#F2F6F8]">
                {mode === 'signin'
                  ? `Sign In as ${accountTypeLabel}`
                  : `Create ${accountTypeLabel} Account`}
              </h2>
              <p className="text-xs text-[#8B9BA3] mt-0.5">
                {mode === 'signin'
                  ? 'Choose the account type you were given, then enter your credentials.'
                  : 'Register a new account for the type you choose below.'}
              </p>
            </div>
          </div>
          {!standalone && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close sign in dialog"
              className="p-2 rounded-lg text-[#8B9BA3] hover:text-[#F2F6F8] hover:bg-[#162228] slotix-transition cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="slotix-stagger p-5 sm:p-6 space-y-5">
          {/* Account Type — Customer / Manager / Admin */}
          <div className="space-y-2">
            <span className="text-xs font-medium text-[#8B9BA3]">Sign in as</span>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#111A1E] border border-[#222A2E]">
              {ACCOUNT_TYPES.map((type) => {
                const TypeIcon = type.icon;
                const selected = accountType === type.id;
                return (
                  <button
                    key={type.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setAccountType(type.id);
                      setErrorMsg(null);
                    }}
                    className={`relative py-2 px-1 rounded-lg text-[11px] font-semibold slotix-transition cursor-pointer flex flex-col items-center gap-1 border ${
                      selected
                        ? 'text-[#1CD4C6] border-transparent'
                        : 'text-[#8B9BA3] border-transparent hover:text-[#F2F6F8] hover:bg-[#111A1E]'
                    }`}
                  >
                    {selected && (
                      <motion.span
                        layoutId="slotix-auth-role-pill"
                        transition={{ type: 'spring', stiffness: 440, damping: 34 }}
                        className="absolute inset-0 rounded-lg border border-[#1CD4C6]/40 bg-[#1CD4C6]/10"
                        aria-hidden="true"
                      />
                    )}
                    <TypeIcon className="relative z-10 w-4 h-4" />
                    <span className="relative z-10">{type.label}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-[#8B9BA3] leading-relaxed">{accountTypeHint}</p>
          </div>

          {/* Segmented Mode Switcher */}
          <div className="relative grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#141618] border border-[#222A2E]">
            {(['signin', 'register'] as const).map((value) => {
              const selected = mode === value;
              return (
                <button
                  key={value}
                  type="button"
                  onClick={() => {
                    setMode(value);
                    setErrorMsg(null);
                  }}
                  className={`relative py-2.5 px-3 rounded-lg text-xs font-semibold slotix-transition whitespace-nowrap cursor-pointer ${
                    selected ? 'text-[#04211d]' : 'text-[#8B9BA3] hover:text-[#F2F6F8]'
                  }`}
                >
                  {selected && (
                    <motion.span
                      layoutId="slotix-auth-mode-pill"
                      transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                      className="absolute inset-0 rounded-lg bg-[linear-gradient(135deg,#1CD4C6,#22E9CE_55%,#15B8AB)] shadow-[0_8px_22px_-12px_rgba(28,212,198,0.9)]"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative z-10">
                    {value === 'signin' ? 'Sign In' : 'Create Account'}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Primary Google Sign-In */}
          <button
            type="button"
            disabled={googleBusy || submitting}
            onClick={() => void handleGoogle()}
            className="w-full min-h-[44px] flex items-center justify-center gap-2.5 rounded-xl bg-[#F2F6F8] hover:bg-white text-[#0B1215] font-semibold text-sm py-2.5 px-4 slotix-transition slotix-press cursor-pointer disabled:opacity-60"
          >
            {googleBusy ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#0B1215]" />
            ) : (
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.94H1.28v3.1A12 12 0 0 0 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.28a12 12 0 0 0 0 10.8l4-3.1Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.94 1.19 15.23 0 12 0A12 12 0 0 0 1.28 6.6l4 3.1c.95-2.83 3.6-4.94 6.72-4.94Z"
                />
              </svg>
            )}
            <span>{googleBusy ? 'Connecting...' : 'Continue with Google'}</span>
          </button>

          {/* Google authenticates the person, not the tab, so say which role wins. */}
          <p className="text-[11px] text-[#8B9BA3] text-center leading-relaxed">
            Continue with Google ignores the tabs above: it signs in with whichever role your
            account already has.
          </p>

          {localAuthEnabled && (
            <p className="text-[11px] text-[#8B9BA3] text-center leading-relaxed">
              Google sign-in requires this site to be an authorized domain in Firebase. Email &amp;
              password below works without that.
            </p>
          )}

          <div className="flex items-center gap-3 text-[11px] text-[#8B9BA3]">
            <div className="h-px flex-1 bg-[#222A2E]" />
            <span>or use email &amp; password</span>
            <div className="h-px flex-1 bg-[#222A2E]" />
          </div>

          {errorMsg && (
            <div className="rounded-xl bg-rose-500/10 border border-rose-500/40 px-3.5 py-2.5 text-xs text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {guidance === 'domain' && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/40 px-3.5 py-3 text-xs text-amber-100 space-y-1.5">
              <p className="font-semibold">This site is not an authorized Firebase domain</p>
              <p className="text-amber-200/90">
                Add <code className="font-mono">localhost</code> once in Firebase (ports do not
                matter), then reload this page and sign in again:
              </p>
              <a
                href={`https://console.firebase.google.com/project/${firebaseProjectId}/authentication/settings`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block font-semibold text-amber-100 underline hover:text-white"
              >
                Open Authentication → Settings → Authorized domains
              </a>
            </div>
          )}

          {passwordDisabled && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/40 px-3.5 py-3 text-xs text-amber-100 space-y-1.5">
              <p className="font-semibold">Email &amp; password sign-in is switched off for this project</p>
              <p className="text-amber-200/90">
                Use <strong>Continue with Google</strong> above. To allow email &amp; password too,
                enable the Email/Password provider in Firebase:
              </p>
              <a
                href={`https://console.firebase.google.com/project/${firebaseProjectId}/authentication/providers`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block font-semibold text-amber-100 underline hover:text-white"
              >
                Open Authentication → Sign-in method
              </a>
            </div>
          )}

          {/* Email / Password Form */}
          <form onSubmit={handleEmailSubmit} autoComplete="off" className="space-y-3.5">
            {mode === 'register' && (
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[#8B9BA3]">Full Name</span>
                <div className="relative">
                  <User className="w-4 h-4 text-[#8B9BA3] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Jordan Taylor"
                    className="w-full min-h-[44px] rounded-xl bg-[#162228] border border-[#32383B] focus:border-[#1CD4C6] focus:outline-none pl-9 pr-3 py-2.5 text-sm text-[#F2F6F8] placeholder:text-[#8B9BA3]/60"
                  />
                </div>
              </label>
            )}

            {mode === 'register' && (
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[#8B9BA3]">
                  Username <span className="opacity-65">(optional)</span>
                </span>
                <div className="relative">
                  <AtSign className="w-4 h-4 text-[#8B9BA3] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    autoComplete="off"
                    minLength={3}
                    maxLength={32}
                    pattern="[a-zA-Z0-9._-]{3,32}"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="jordan.taylor"
                    className="w-full min-h-[44px] rounded-xl bg-[#162228] border border-[#32383B] focus:border-[#1CD4C6] focus:outline-none pl-9 pr-3 py-2.5 text-sm text-[#F2F6F8] placeholder:text-[#8B9BA3]/60"
                  />
                </div>
              </label>
            )}

            <label className="block space-y-1">
              <span className="text-xs font-medium text-[#8B9BA3]">Email Address</span>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#8B9BA3] absolute left-3 top-1/2 -translate-y-1/2" />
                                  <input
                    type="email"
                    required
                    disabled={passwordDisabled}
                    value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="driver@example.com"
                  className="w-full min-h-[44px] rounded-xl bg-[#162228] border border-[#32383B] focus:border-[#1CD4C6] focus:outline-none pl-9 pr-3 py-2.5 text-sm text-[#F2F6F8] placeholder:text-[#8B9BA3]/60"
                />
              </div>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-[#8B9BA3]">Password</span>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#8B9BA3] absolute left-3 top-1/2 -translate-y-1/2" />
                                  <input
                    ref={passwordInputRef}
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    name="slotix-password"
                    disabled={passwordDisabled}
                    value={password}
                  onChange={(e) => setPassword(e.target.value)}
                                      placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter password'}
                  className="w-full min-h-[44px] rounded-xl bg-[#162228] border border-[#32383B] focus:border-[#1CD4C6] focus:outline-none pl-9 pr-11 py-2.5 text-sm text-[#F2F6F8] placeholder:text-[#8B9BA3]/60"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[#8B9BA3] hover:text-[#F2F6F8] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </label>

            {mode === 'register' && (
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[#8B9BA3]">
                  Phone Number <span className="opacity-65">(optional)</span>
                </span>
                <div className="relative">
                  <Phone className="w-4 h-4 text-[#8B9BA3] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+1 (415) 555-0192"
                    className="w-full min-h-[44px] rounded-xl bg-[#162228] border border-[#32383B] focus:border-[#1CD4C6] focus:outline-none pl-9 pr-3 py-2.5 text-sm text-[#F2F6F8] placeholder:text-[#8B9BA3]/60"
                  />
                </div>
              </label>
            )}

            <button
              type="submit"
              disabled={submitting || googleBusy || passwordDisabled}
              className="w-full min-h-[44px] rounded-xl bg-[#1CD4C6] hover:bg-[#2ADFD2] disabled:opacity-60 py-2.5 text-sm font-semibold text-[#062421] slotix-transition slotix-press cursor-pointer flex items-center justify-center gap-2"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{mode === 'signin' ? `Sign In as ${accountTypeLabel}` : `Create ${accountTypeLabel} Account`}</span>
            </button>
          </form>

          {mode === 'register' && accountType === 'admin' && (
            <p className="text-[11px] text-amber-200/90 text-center leading-relaxed">
              Admin accounts are limited to authorized administrator emails.
            </p>
          )}

          <p className="text-[11px] text-[#8B9BA3] text-center leading-relaxed">
            Managers are assigned their facilities by a Platform Administrator in the Admin
            Console → Parking Managers.
          </p>
        </div>
      </motion.div>
      </div>
    </motion.div>
  );
}
