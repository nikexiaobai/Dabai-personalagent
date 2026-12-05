interface AuthGateProps {
  tokenInput: string;
  loading: boolean;
  error: string | null;
  onTokenChange: (next: string) => void;
  onSubmit: () => Promise<void>;
}

export function AuthGate({
  tokenInput,
  loading,
  error,
  onTokenChange,
  onSubmit,
}: AuthGateProps) {
  return (
    <div className="app app--auth">
      <form
        className="app__auth-card"
        onSubmit={(e) => {
          e.preventDefault();
          void onSubmit();
        }}
      >
        <img src="/avatar.jpg" alt="Dabai" className="app__auth-logo" />
        <h1>输入访问令牌</h1>
        <p>当前 Brain 已开启 OWNER_TOKEN 鉴权，请输入令牌后继续使用。</p>
        {error && <div className="app__auth-err">{error}</div>}
        <input
          type="password"
          value={tokenInput}
          onChange={(e) => onTokenChange(e.target.value)}
          placeholder="请输入 brain/.env 中配置的 OWNER_TOKEN"
          autoFocus
        />
        <button type="submit" disabled={loading || !tokenInput.trim()}>
          {loading ? '验证中...' : '解锁进入 Dabai'}
        </button>
      </form>
    </div>
  );
}
