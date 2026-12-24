import { useEffect, useState } from 'react';
import type { SkillSummary } from '../api/client';

interface MemoryDrawerProps {
  open: boolean;
  content: string;
  skills: SkillSummary[];
  onClose: () => void;
  onSave: (content: string) => Promise<void>;
}

export function MemoryDrawer({
  open,
  content,
  skills,
  onClose,
  onSave,
}: MemoryDrawerProps) {
  const [draft, setDraft] = useState(content);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    setDraft(content);
  }, [content, open]);

  if (!open) return null;

  const handleSave = async () => {
    setSaving(true);
    setStatus(null);
    try {
      await onSave(draft);
      setStatus('已保存到 data/MEMORY.md，下轮对话即时生效');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div>
            <h2>长期记忆（MEMORY.md）</h2>
            <p>纯 Markdown，与 VS Code 直改完全等价</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            关闭
          </button>
        </div>

        <textarea
          className="memory-editor"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
        />

        <div className="drawer-footer">
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {saving ? '保存中…' : '保存记忆'}
          </button>
          {status && <span className="status-text">{status}</span>}
        </div>

        <div className="skills-section">
          <h3>已发现按需技能（data/skills/*/SKILL.md）</h3>
          {skills.length === 0 ? (
            <p className="muted">暂无技能，可在 data/skills/ 下新建目录添加。</p>
          ) : (
            <ul>
              {skills.map((skill) => (
                <li key={skill.name}>
                  <strong>{skill.name}</strong>
                  <span>{skill.description}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
