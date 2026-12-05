import type { Dispatch, SetStateAction } from 'react';
import type { CreateTaskRequest, SessionSummary, TaskItem, UpdateTaskRequest } from '@dabai/shared';
import {
  clearCompletedTasks,
  createTask,
  deleteTask,
  dispatchTask,
  listSessions,
  listTasks,
  stopTask,
  updateTask,
} from '../api/chat';

export function useTaskActions(deps: {
  setTasks: Dispatch<SetStateAction<TaskItem[]>>;
  setSessions: Dispatch<SetStateAction<SessionSummary[]>>;
  setError: Dispatch<SetStateAction<string | null>>;
  refreshAll: () => Promise<unknown>;
}) {
  const { setTasks, setSessions, setError, refreshAll } = deps;

  const syncTasksAndSessions = async () => {
    const [nextTasks, nextSessions] = await Promise.all([listTasks(), listSessions()]);
    setTasks(nextTasks);
    setSessions(nextSessions);
  };

  const handleToggleTask = async (task: TaskItem) => {
    const nextStatus = task.status === 'done' ? 'todo' : 'done';
    setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, status: nextStatus } : t)));
    try {
      await updateTask(task.id, { status: nextStatus });
      setTasks(await listTasks());
    } catch (e) {
      setError(e instanceof Error ? e.message : '更新任务状态失败');
      void refreshAll().catch(() => {});
    }
  };

  const handleCreateTask = async (req: CreateTaskRequest): Promise<TaskItem> => {
    const created = await createTask(req);
    await syncTasksAndSessions();
    return created;
  };

  const handleUpdateTask = async (id: string, req: UpdateTaskRequest) => {
    await updateTask(id, req);
    setTasks(await listTasks());
  };

  const handleDispatchTask = async (id: string) => {
    await dispatchTask(id);
    await syncTasksAndSessions();
  };

  const handleStopTask = async (id: string) => {
    await stopTask(id);
    setTasks(await listTasks());
  };

  const handleDeleteTask = async (id: string) => {
    await deleteTask(id);
    await syncTasksAndSessions();
  };

  const handleClearCompletedTasks = async () => {
    await clearCompletedTasks();
    await syncTasksAndSessions();
  };

  return {
    handleToggleTask,
    handleCreateTask,
    handleUpdateTask,
    handleDispatchTask,
    handleStopTask,
    handleDeleteTask,
    handleClearCompletedTasks,
  };
}
