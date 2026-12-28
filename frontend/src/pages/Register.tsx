import { useState, useEffect, useRef, FormEvent, ClipboardEvent, KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import api from '../utils/api';
import { useClub } from '../contexts/ClubContext';
import { Trophy, Eye, EyeOff, CheckCircle, ChevronDown, ChevronUp } from 'lucide-react';

const TSHIRT_SIZES = ['', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];
const LOWER_SIZES  = ['', '28', '30', '32', '34', '36', '38', '40', '42'];
const SLEEVES      = ['', 'Half Sleeve', 'Full Sleeve'];

const emptyKit = { tshirt_size: '', lower_size: '', sleeve: '' };

export default function Register() {
  const { club } = useClub();
  const [form, setForm] = useState({
    name: '', email: '', password: '', confirmPassword: '', phone: '',
    date_of_birth: '', jersey_number: '', jersey_label: '',
  });
  const [whites, setWhites] = useState({ ...emptyKit });
  const [colored, setColored] = useState({ ...emptyKit });
  const [showKitSection, setShowKitSection] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  // ── Email verification (OTP) — only when the admin has enabled it ──
  const [verifyOn, setVerifyOn]           = useState<boolean | null>(null);
  const [step, setStep]                   = useState<'email' | 'code' | 'details'>('email');
  const [digits, setDigits]               = useState<string[]>(Array(6).fill(''));
  const [verifyToken, setVerifyToken]     = useState('');
  const [sending, setSending]             = useState(false);
  const [confirming, setConfirming]       = useState(false);
  const [resendIn, setResendIn]           = useState(0);
  const [codeError, setCodeError]         = useState(false);
  const boxRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    api.get('/public/about')
      .then(r => setVerifyOn(!!r.data.email_verification_enabled))
      .catch(() => setVerifyOn(false));
  }, []);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn(s => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  const sendCode = async (e?: FormEvent) => {
    e?.preventDefault();
    setError(''); setCodeError(false);
    setSending(true);
    try {
      const { data } = await api.post('/auth/send-verification', { email: form.email });
      setDigits(Array(6).fill(''));
      setResendIn(data.resend_in ?? 60);
      setStep('code');
      setTimeout(() => boxRefs.current[0]?.focus(), 50);
    } catch (err: any) {
      if (err.response?.data?.retry_after) setResendIn(err.response.data.retry_after);
      setError(err.response?.data?.error || 'Could not send the code. Please try again.');
    } finally { setSending(false); }
  };

  const confirmCode = async (e?: FormEvent) => {
    e?.preventDefault();
    const code = digits.join('');
    if (code.length !== 6) { setError('Enter the 6-digit code'); setCodeError(true); return; }
    setError(''); setCodeError(false);
    setConfirming(true);
    try {
      const { data } = await api.post('/auth/verify-email', { email: form.email, code });
      setVerifyToken(data.verification_token);
      setStep('details');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Verification failed');
      setCodeError(true);
      if (err.response?.data?.code === 'CODE_EXPIRED') setResendIn(0);
    } finally { setConfirming(false); }
  };

  const setDigit = (i: number, v: string) => {
    const d = v.replace(/\D/g, '').slice(-1);
    setDigits(prev => prev.map((x, idx) => (idx === i ? d : x)));
    setCodeError(false);
    if (d && i < 5) boxRefs.current[i + 1]?.focus();
  };
  const onDigitKey = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[i] && i > 0) boxRefs.current[i - 1]?.focus();
  };
  const onDigitPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!text) return;
    e.preventDefault();
    setDigits(Array.from({ length: 6 }, (_, i) => text[i] ?? ''));
    boxRefs.current[Math.min(text.length, 5)]?.focus();
  };

  const changeEmail = () => { setStep('email'); setError(''); setCodeError(false); setDigits(Array(6).fill('')); };

  const update = (field: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm(f => ({ ...f, [field]: e.target.value }));

  const copyWhitesToColored = () => setColored({ ...whites });
  const copyColoredToWhites = () => setWhites({ ...colored });

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (form.password !== form.confirmPassword) { setError('Passwords do not match'); return; }
    if (form.password.length < 6) { setError('Password must be at least 6 characters'); return; }
    setLoading(true);
    try {
      await api.post('/auth/register', {
        name: form.name, email: form.email, password: form.password, phone: form.phone,
        date_of_birth: form.date_of_birth || null,
        jersey_number: form.jersey_number || null,
        jersey_label:  form.jersey_label  || null,
        whites_tshirt_size: whites.tshirt_size || null,
        whites_lower_size:  whites.lower_size  || null,
        whites_sleeve:      whites.sleeve      || null,
        colored_tshirt_size: colored.tshirt_size || null,
        colored_lower_size:  colored.lower_size  || null,
        colored_sleeve:      colored.sleeve      || null,
        verification_token:  verifyOn ? verifyToken : undefined,
      });
      setSubmitted(true);
    } catch (err: any) {
      if (err.response?.data?.code === 'EMAIL_NOT_VERIFIED') {
        setVerifyOn(true); setVerifyToken(''); setStep('email');
      }
      setError(err.response?.data?.error || 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-900 via-blue-800 to-blue-600 flex items-center justify-center p-4">
      <div className="w-full max-w-lg">
        <Link to="/public/about" className="block text-center mb-8 group">
          <div className={`inline-flex items-center justify-center w-16 h-16 rounded-full mb-4 transition-opacity group-hover:opacity-80 ${club?.logo_url ? '' : 'bg-yellow-400 group-hover:bg-yellow-300'}`}>
            {club?.logo_url
              ? <img src={club.logo_url} alt="logo" className="w-16 h-16 object-contain rounded-full" />
              : <Trophy size={32} className="text-blue-900" />}
          </div>
          <h1 className="text-3xl font-bold text-white">{club?.club_name || 'Skyhawks Cricket Club'}</h1>
          <p className="text-blue-200 mt-1 group-hover:text-blue-100 transition-colors">← Back to Home</p>
        </Link>

        {submitted ? (
          <div className="bg-white rounded-2xl shadow-2xl p-8 text-center">
            <div className="inline-flex items-center justify-center w-16 h-16 bg-green-100 rounded-full mb-4">
              <CheckCircle size={36} className="text-green-600" />
            </div>
            <h2 className="text-xl font-bold text-gray-900 mb-2">Registration Submitted!</h2>
            <p className="text-gray-600 mb-6">Your request has been sent to the club manager for approval. You will be able to log in once approved.</p>
            <Link to="/login" className="btn-primary inline-block px-6 py-2.5">Back to Sign In</Link>
          </div>
        ) : (
          <div className="bg-white rounded-2xl shadow-2xl p-8">
            <h2 className="text-xl font-bold text-gray-800 mb-6">Create Account</h2>

            {verifyOn === null && <p className="text-sm text-gray-400 text-center py-6">Loading…</p>}

            {verifyOn && (
              <div className="flex items-center gap-1.5 mb-6 text-xs">
                {([['email', 'Verify email'], ['code', 'Enter code'], ['details', 'Your details']] as const).map(([key, label], i, arr) => {
                  const order = ['email', 'code', 'details'];
                  const done = order.indexOf(step) > i;
                  const cur  = step === key;
                  return (
                    <div key={key} className="flex items-center gap-1.5 flex-1 last:flex-none">
                      <span className={`flex items-center gap-1.5 font-semibold whitespace-nowrap ${done ? 'text-green-600' : cur ? 'text-blue-800' : 'text-gray-400'}`}>
                        <span className={`w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px] ${done ? 'bg-green-600 text-white' : cur ? 'bg-blue-800 text-white' : 'bg-gray-200 text-gray-500'}`}>
                          {done ? '✓' : i + 1}
                        </span>
                        {label}
                      </span>
                      {i < arr.length - 1 && <span className="flex-1 h-0.5 bg-gray-200 min-w-[8px]" />}
                    </div>
                  );
                })}
              </div>
            )}

            {error && <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-3 mb-4 text-sm">{error}</div>}

            {verifyOn && step === 'email' && (
              <form onSubmit={sendCode} className="space-y-2">
                <label className="block text-sm font-medium text-gray-700 mb-1">Email Address *</label>
                <div className="flex gap-2">
                  <input type="email" className="input-field" placeholder="john@example.com" value={form.email}
                    onChange={update('email')} required autoFocus />
                  <button type="submit" disabled={sending || !form.email} className="btn-primary whitespace-nowrap px-4">
                    {sending ? 'Sending…' : 'Verify Email'}
                  </button>
                </div>
                <p className="text-xs text-gray-500">We'll email you a 6-digit code to confirm this address before you continue.</p>
              </form>
            )}

            {verifyOn && step === 'code' && (
              <form onSubmit={confirmCode}>
                <div className="bg-blue-50 border border-blue-200 text-blue-800 rounded-lg p-3 mb-4 text-sm">
                  We sent a 6-digit code to <strong>{form.email}</strong>. It expires in 10 minutes.
                </div>
                <label className="block text-sm font-medium text-gray-700 text-center">Enter verification code</label>
                <div className="flex gap-2 justify-center my-4">
                  {digits.map((d, i) => (
                    <input key={i} ref={el => { boxRefs.current[i] = el; }}
                      inputMode="numeric" autoComplete={i === 0 ? 'one-time-code' : 'off'} maxLength={1}
                      value={d} onChange={e => setDigit(i, e.target.value)}
                      onKeyDown={e => onDigitKey(i, e)} onPaste={onDigitPaste}
                      className={`w-11 h-14 text-center text-2xl font-bold border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 ${codeError ? 'border-red-400' : 'border-gray-300'}`} />
                  ))}
                </div>
                <div className="flex justify-between text-sm mb-5 px-1">
                  <button type="button" onClick={changeEmail} className="text-blue-700 hover:underline">← Change email</button>
                  {resendIn > 0
                    ? <span className="text-gray-500">Resend code in <strong>0:{String(resendIn).padStart(2, '0')}</strong></span>
                    : <button type="button" onClick={() => sendCode()} disabled={sending} className="text-blue-700 hover:underline">{sending ? 'Sending…' : 'Resend code'}</button>}
                </div>
                <button type="submit" disabled={confirming || digits.join('').length !== 6} className="btn-primary w-full py-3 text-base">
                  {confirming ? 'Checking…' : 'Confirm Code'}
                </button>
              </form>
            )}

            {verifyOn === false || (verifyOn && step === 'details') ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              {verifyOn && (
                <div className="flex items-center gap-2 bg-green-50 border border-green-200 text-green-800 rounded-lg px-3 py-2 text-sm">
                  <CheckCircle size={16} /> Email verified
                </div>
              )}
              {/* ── Basic Info ── */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Full Name *</label>
                <input type="text" className="input-field" placeholder="John Smith" value={form.name} onChange={update('name')} required />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Email Address *</label>
                <input type="email" className={`input-field ${verifyOn ? 'bg-green-50 border-green-300 text-green-800' : ''}`} placeholder="john@example.com"
                  value={form.email} onChange={update('email')} required readOnly={!!verifyOn} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Phone</label>
                  <input type="tel" className="input-field" placeholder="+65 9123 4567" value={form.phone} onChange={update('phone')} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Date of Birth</label>
                  <input type="date" className="input-field" value={form.date_of_birth} onChange={update('date_of_birth')} />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Password *</label>
                <div className="relative">
                  <input type={showPass ? 'text' : 'password'} className="input-field pr-10" placeholder="Min. 6 characters"
                    value={form.password} onChange={update('password')} required />
                  <button type="button" onClick={() => setShowPass(!showPass)} className="absolute right-3 top-2.5 text-gray-400 hover:text-gray-600">
                    {showPass ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Confirm Password *</label>
                <input type={showPass ? 'text' : 'password'} className="input-field" placeholder="Repeat password"
                  value={form.confirmPassword} onChange={update('confirmPassword')} required />
              </div>

              {/* ── Jersey / Kit Details (collapsible) ── */}
              <div className="border border-gray-200 rounded-xl overflow-hidden">
                <button type="button" onClick={() => setShowKitSection(v => !v)}
                  className="w-full flex items-center justify-between px-4 py-3 bg-gray-50 hover:bg-gray-100 transition-colors text-sm font-medium text-gray-700">
                  <span>🏏 Jersey & Kit Preferences <span className="text-gray-400 font-normal">(optional)</span></span>
                  {showKitSection ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>

                {showKitSection && (
                  <div className="p-4 space-y-4">
                    {/* Jersey identity */}
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Jersey Number</label>
                        <input type="text" className="input-field" placeholder="e.g. 7" value={form.jersey_number} onChange={update('jersey_number')} />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Jersey Label / Name</label>
                        <input type="text" className="input-field" placeholder="e.g. SMITH" value={form.jersey_label} onChange={update('jersey_label')} />
                      </div>
                    </div>

                    {/* Whites */}
                    <div className="bg-gray-50 rounded-lg p-3">
                      <p className="text-xs font-semibold text-gray-700 mb-2 uppercase tracking-wide">⚪ Whites</p>
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">T-Shirt Size</label>
                          <select className="input-field text-sm" value={whites.tshirt_size} onChange={e => setWhites(w => ({ ...w, tshirt_size: e.target.value }))}>
                            {TSHIRT_SIZES.map(s => <option key={s} value={s}>{s || '—'}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">Lower Size</label>
                          <select className="input-field text-sm" value={whites.lower_size} onChange={e => setWhites(w => ({ ...w, lower_size: e.target.value }))}>
                            {LOWER_SIZES.map(s => <option key={s} value={s}>{s || '—'}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">Sleeve</label>
                          <select className="input-field text-sm" value={whites.sleeve} onChange={e => setWhites(w => ({ ...w, sleeve: e.target.value }))}>
                            {SLEEVES.map(s => <option key={s} value={s}>{s || '—'}</option>)}
                          </select>
                        </div>
                      </div>
                      <button type="button" onClick={copyWhitesToColored}
                        className="mt-2 text-xs text-blue-600 hover:underline">Copy Whites → Colored</button>
                    </div>

                    {/* Colored */}
                    <div className="bg-blue-50 rounded-lg p-3">
                      <p className="text-xs font-semibold text-gray-700 mb-2 uppercase tracking-wide">🔵 Colored</p>
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">T-Shirt Size</label>
                          <select className="input-field text-sm" value={colored.tshirt_size} onChange={e => setColored(c => ({ ...c, tshirt_size: e.target.value }))}>
                            {TSHIRT_SIZES.map(s => <option key={s} value={s}>{s || '—'}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">Lower Size</label>
                          <select className="input-field text-sm" value={colored.lower_size} onChange={e => setColored(c => ({ ...c, lower_size: e.target.value }))}>
                            {LOWER_SIZES.map(s => <option key={s} value={s}>{s || '—'}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">Sleeve</label>
                          <select className="input-field text-sm" value={colored.sleeve} onChange={e => setColored(c => ({ ...c, sleeve: e.target.value }))}>
                            {SLEEVES.map(s => <option key={s} value={s}>{s || '—'}</option>)}
                          </select>
                        </div>
                      </div>
                      <button type="button" onClick={copyColoredToWhites}
                        className="mt-2 text-xs text-blue-600 hover:underline">Copy Colored → Whites</button>
                    </div>
                  </div>
                )}
              </div>

              <button type="submit" disabled={loading} className="btn-primary w-full py-3 text-base mt-2">
                {loading ? 'Submitting...' : 'Request to Join'}
              </button>
            </form>
            ) : null}

            <p className="text-center text-sm text-gray-600 mt-6">
              Already a member? <Link to="/login" className="text-blue-700 font-medium hover:underline">Sign in</Link>
            </p>
          </div>
        )}

        <p className="text-center text-blue-200 text-xs mt-4">
          Registrations require approval from a manager or admin.
        </p>
      </div>
    </div>
  );
}
