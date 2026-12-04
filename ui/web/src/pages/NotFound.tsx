import { Link } from 'react-router-dom';
import './NotFound.scss';

export function NotFound() {
  return (
    <main className="not-found">
      <p className="not-found__code">404</p>
      <h1 className="not-found__title">这个页面不存在</h1>
      <p className="not-found__desc">链接可能已失效，或者对话已被删除。</p>
      <Link to="/" className="not-found__link">
        回到对话
      </Link>
    </main>
  );
}
