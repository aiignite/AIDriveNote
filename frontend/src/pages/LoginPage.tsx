import React, { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import { authApi } from '../services/auth';
import Logo from '../components/Logo';

const LoginPage: React.FC = () => {
  const { login, guestLogin, user, isLoading } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [guestLoading, setGuestLoading] = useState(false);
  const [registrationEnabled, setRegistrationEnabled] = useState(true);
  const [guestEnabled, setGuestEnabled] = useState(true);
  const [guestIdleMinutes, setGuestIdleMinutes] = useState(120);

  useEffect(() => {
    authApi.getConfig()
      .then(cfg => {
        setRegistrationEnabled(Boolean(cfg.registrationEnabled));
        setGuestEnabled(Boolean(cfg.guestLoginEnabled));
        if (cfg.guestIdleTimeoutMinutes > 0) {
          setGuestIdleMinutes(cfg.guestIdleTimeoutMinutes);
        }
      })
      .catch(() => { /* 查询失败按默认展示，后端仍会拦截 */ });
  }, []);

  if (!isLoading && user) {
    return <Navigate to="/" replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      await login(email, password);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoading(false);
    }
  };

  const handleGuestLogin = async () => {
    setGuestLoading(true);
    try {
      await guestLogin();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '匿名登录失败');
    } finally {
      setGuestLoading(false);
    }
  };

  const inputClass = 'w-full rounded-xl border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/90 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-zinc-500 px-3.5 py-2.5 text-sm outline-none transition-colors focus:border-orange-500 focus:ring-2 focus:ring-orange-500/15';

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-orange-50/80 via-white to-amber-50/70 dark:from-zinc-950 dark:via-zinc-950 dark:to-zinc-900 px-4 py-8">
      <form onSubmit={handleSubmit} className="w-full max-w-md bg-white dark:bg-zinc-900 rounded-2xl shadow-xl p-8 border border-gray-200/80 dark:border-zinc-800">
        <div className="flex items-center gap-3 mb-1.5">
          <Logo size={36} />
          <h1 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white">AIDriveNote</h1>
        </div>
        <p className="text-sm text-gray-500 dark:text-zinc-400 mb-6">专注写作、双向链接与 AI 知识协同工作台</p>

        <label htmlFor="login-email" className="block text-xs font-medium text-gray-700 dark:text-zinc-300 mb-1.5">邮箱</label>
        <input
          id="login-email"
          type="email"
          required
          autoComplete="email"
          placeholder="name@example.com"
          value={email}
          onChange={e => setEmail(e.target.value)}
          className={`${inputClass} mb-4`}
        />

        <label htmlFor="login-password" className="block text-xs font-medium text-gray-700 dark:text-zinc-300 mb-1.5">密码</label>
        <div className="relative mb-6">
          <input
            id="login-password"
            type={showPassword ? 'text' : 'password'}
            required
            autoComplete="current-password"
            placeholder="输入登录密码"
            value={password}
            onChange={e => setPassword(e.target.value)}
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
          {loading ? '登录中…' : '登录'}
        </button>

        {registrationEnabled && (
          <p className="text-sm text-center mt-4 text-gray-500 dark:text-zinc-400">
            没有账号？ <Link to="/register" className="font-medium text-orange-600 hover:underline dark:text-orange-400">立即注册</Link>
          </p>
        )}

        {guestEnabled && (
          <>
            <div className="flex items-center gap-3 my-5">
              <span className="h-px flex-1 bg-gray-200 dark:bg-zinc-800" />
              <span className="text-xs text-gray-400 dark:text-zinc-500">或</span>
              <span className="h-px flex-1 bg-gray-200 dark:bg-zinc-800" />
            </div>
            <button
              type="button"
              onClick={() => void handleGuestLogin()}
              disabled={guestLoading || loading}
              className="w-full rounded-xl border border-orange-300 dark:border-orange-800/80 text-orange-600 dark:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-950/40 py-2.5 text-sm font-semibold disabled:opacity-50 transition-colors"
            >
              {guestLoading ? '进入中…' : '免注册匿名体验'}
            </button>
            <p className="text-xs text-center mt-3 text-gray-400 dark:text-zinc-500 leading-relaxed">
              无需注册即可体验多模态笔记、文档解析、知识蒸馏、本地同步与免费 AI 模型。
              数据在 <span className="tabular-nums">{guestIdleMinutes >= 60 ? `${guestIdleMinutes / 60} 小时` : `${guestIdleMinutes} 分钟`}</span> 无操作后自动清除。
            </p>
          </>
        )}
      </form>
    </div>
  );
};

export default LoginPage;
