import type { ReactNode } from 'react';
import './PlaceholderPage.scss';

interface PlaceholderPageProps {
  icon: ReactNode;
  title: string;
  description: string;
}

export function PlaceholderPage({ icon, title, description }: PlaceholderPageProps) {
  return (
    <main className="placeholder-page">
      <div className="placeholder-page__card">
        <div className="placeholder-page__icon">{icon}</div>
        <h1 className="placeholder-page__title">{title}</h1>
        <p className="placeholder-page__desc">{description}</p>
      </div>
    </main>
  );
}
