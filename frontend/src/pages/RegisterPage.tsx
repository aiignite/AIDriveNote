import React, { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import { authApi } from '../services/auth';
import Logo from '../components/Logo';

type RegisterMode = 'email' | 'code' | 'password';

const RESEND_COOLDOWN_SECONDS = 60;

const RegisterPage: React.FC = () => {
  const { register, user, isLoading } = useAuth();
  const [mode, setMode] = useState<RegisterMode>('email');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [alreadyRegistered, setAlreadyRegistered] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [registrationClosed, setRegistrationClosed] = useState<boolean | null>(null);

  useEffect(() => {
    authApi.getConfig()
      .then(cfg => setRegistrationClosed(!cfg.registrationEnabled))
      .catch(() => setRegistrationClosed(false));
    if (cooldown <= 0) return;
    const timer = setInterval(() => setCooldown(c => (c > 0 ? c - 1 : 0)), 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  if (!isLoading && user) {
    return <Navigate to="/" replace />;
  }

  const stepLabel = mode === 'email' ? '第 1/3 步 · 填写邮箱' : mode === 'code' ? '第 2/3 步 · 邮箱验证' : '第 3/3 步 · 设置密码';

  const handleSendCode = async () => {
    setAlreadyRegistered(false);
    setLoading(true);
    try {
      await authApi.requestRegister(email.trim(), name.trim());
      setCooldown(RESEND_COOLDOWN_SECONDS);
      setMode('code');
      toast.success('验证码已发送，请查收邮件');
    } catch (err) {
      const message = err instanceof Error ? err.message : '发送验证码失败';
      if (message.includes('已注册')) setAlreadyRegistered(true);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyCode = async () => {
    setAlreadyRegistered(false);
    setLoading(true);
    try {
      await authApi.verifyRegisterCode(email.trim(), code.trim());
      setMode('password');
    } catch (err) {
      const message = err instanceof Error ? err.message : '验证码校验失败';
      if (message.includes('已注册')) setAlreadyRegistered(true);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  const handleComplete = async () => {
    setLoading(true);
    try {
      await register(email.trim(), password, code.trim());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '注册失败');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'email') void handleSendCode();
    else if (mode === 'code') void handleVerifyCode();
    else void handleComplete();
  };

  const backTo = () => {
    setAlreadyRegistered(false);
    setMode(mode === 'password' ? 'code' : 'email');
  };

  const resendCode = async () => {
    if (cooldown > 0 || loading) return;
    setLoading(true);
    try {
      await authApi.requestRegister(email.trim(), name.trim());
      setCooldown(RESEND_COOLDOWN_SECONDS);
      toast.success('验证码已重新发送');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '重新发送失败');
    } finally {
      setLoading(false);
    }
  };

  const inputClass = 'w-full rounded-xl border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/90 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-zinc-500 px-3.5 py-2.5 text-sm outline-none transition-colors focus:border-orange-500 focus:ring-2 focus:ring-orange-500/15';

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-orange-50/80 via-white to-amber-50/70 dark:from-zinc-950 dark:via-zinc-950 dark:to-zinc-900 px-4 py-8">
      <form onSubmit={handleSubmit} className="w-full max-w-md bg-white dark:bg-zinc-900 rounded-2xl shadow-xl p-8 border border-gray-200/80 dark:border-zinc-800">
        <div className="flex items-center gap-3 mb-1.5">
          <Logo size={36} />
          <h1 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white">创建账号</h1>
        </div>
        <p className="text-sm text-gray-500 dark:text-zinc-400 mb-6">
          {stepLabel}
          {mode !== 'email' && (
            <button type="button" onClick={backTo} className="ml-2 font-medium text-orange-600 hover:underline dark:text-orange-400">
              返回上一步
            </button>
          )}
        </p>

        {registrationClosed ? (
          <div className="mb-6 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-4 text-sm text-amber-800 dark:text-amber-200">
            <p className="mb-3">当前为测试环境，未开放自助注册。测试账号请联系管理员开通。</p>
            <Link to="/login" className="inline-block rounded-lg bg-orange-600 hover:bg-orange-700 text-white px-4 py-2 font-medium">
              去登录
            </Link>
          </div>
        ) : alreadyRegistered ? (
          <div className="mb-6 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-4 text-sm text-amber-800 dark:text-amber-200">
            <p className="mb-3">该邮箱已注册，可直接登录。</p>
            <div className="flex gap-3">
              <Link to="/login" className="rounded-lg bg-orange-600 hover:bg-orange-700 text-white px-4 py-2 font-medium">
                去登录
              </Link>
              <button
                type="button"
                onClick={() => setAlreadyRegistered(false)}
                className="rounded-lg border border-amber-300 dark:border-amber-700 px-4 py-2 font-medium hover:bg-amber-100 dark:hover:bg-amber-900/50"
              >
                重新填写
              </button>
            </div>
          </div>
        ) : mode === 'email' ? (
          <>
            <label htmlFor="reg-name" className="block text-xs font-medium text-gray-700 dark:text-zinc-300 mb-1.5">姓名</label>
            <input
              id="reg-name"
              required
              autoComplete="name"
              maxLength={100}
              placeholder="你的称呼"
              value={name}
              onChange={e => setName(e.target.value)}
              className={`${inputClass} mb-4`}
            />
            <label htmlFor="reg-email" className="block text-xs font-medium text-gray-700 dark:text-zinc-300 mb-1.5">邮箱</label>
            <input
              id="reg-email"
              type="email"
              required
              autoComplete="email"
              placeholder="name@example.com"
              value={email}
              onChange={e => setEmail(e.target.value)}
              className={`${inputClass} mb-6`}
            />
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-orange-600 hover:bg-orange-700 text-white py-2.5 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {loading ? '发送中…' : '发送验证码'}
            </button>
          </>
        ) : mode === 'code' ? (
          <>
            <p className="text-sm text-gray-500 dark:text-zinc-400 mb-4">
              验证码已发送至 <span className="font-medium text-gray-800 dark:text-zinc-200">{email}</span>，10 分钟内有效。
            </p>
            <label htmlFor="reg-code" className="block text-xs font-medium text-gray-700 dark:text-zinc-300 mb-1.5">验证码</label>
            <input
              id="reg-code"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
              placeholder="输入数字验证码"
              value={code}
              onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
              className={`${inputClass} tabular-nums mb-4 tracking-[0.25em]`}
            />
            <div className="flex items-center justify-between mb-6 text-sm">
              <button
                type="button"
                onClick={resendCode}
                disabled={cooldown > 0 || loading}
                className="tabular-nums text-orange-600 hover:underline disabled:text-gray-400 disabled:no-underline dark:text-orange-400"
              >
                {cooldown > 0 ? `${cooldown} 秒后可重发` : '重新发送'}
              </button>
            </div>
            <button
              type="submit"
              disabled={loading || !code.trim()}
              className="w-full rounded-xl bg-orange-600 hover:bg-orange-700 text-white py-2.5 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {loading ? '校验中…' : '下一步'}
            </button>
          </>
        ) : (
          <>
            <label htmlFor="reg-password" className="block text-xs font-medium text-gray-700 dark:text-zinc-300 mb-1.5">设置密码</label>
            <div className="relative mb-6">
              <input
                id="reg-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={6}
                autoComplete="new-password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="至少 6 位字符"
                className={`${inputClass} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowPassword(v => !v)}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                title={showPassword ? '隐藏密码' : '显示密码'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-gray-400 hover:text-gray-600 dark:text-zinc-500 dark:hover:text-zinc-300"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-orange-600 hover:bg-orange-700 text-white py-2.5 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {loading ? '注册中…' : '完成注册'}
            </button>
          </>
        )}

        <p className="text-sm text-center mt-4 text-gray-500 dark:text-zinc-400">
          已有账号？ <Link to="/login" className="font-medium text-orange-600 hover:underline dark:text-orange-400">登录</Link>
        </p>
      </form>
    </div>
  );
};

export default RegisterPage;
