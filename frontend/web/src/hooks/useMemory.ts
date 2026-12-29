import { useCallback, useEffect, useState } from 'react';
import { agentService } from '../api/service';
import type { SkillSummary } from '../types/agent';

export function useMemory(settingsKey: string) {
  const [memoryContent, setMemoryContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await agentService.getMemory();
      setMemoryContent(data.content);
      setSavedContent(data.content);
      setSkills(data.skills);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取记忆失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, settingsKey]);

  const saveMemory = useCallback(async (nextContent: string) => {
    setSaving(true);
    setError(null);
    try {
      await agentService.saveMemory(nextContent);
      setMemoryContent(nextContent);
      setSavedContent(nextContent);
      setLastSavedAt(new Date().toISOString());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存记忆失败');
      return false;
    } finally {
      setSaving(false);
    }
  }, []);

  const isDirty = memoryContent !== savedContent;

  return {
    memoryContent,
    setMemoryContent,
    savedContent,
    isDirty,
    skills,
    loading,
    saving,
    lastSavedAt,
    error,
    refresh,
    saveMemory,
  };
}
