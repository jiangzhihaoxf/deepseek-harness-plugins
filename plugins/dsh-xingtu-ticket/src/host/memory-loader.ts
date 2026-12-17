// 项目记忆加载器：读取 projectRoot 下的 MEMORY.md、AGENTS.md 与近期日记（YYYY-MM-DD.md），供工单处理时注入上下文。
import { join } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';

export interface MemoryContext {
  index: string;
  recent: string;
  agents: string;
}

const DIARY_RE = /^\d{4}-\d{2}-\d{2}\.md$/;

async function readTextOrEmpty(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return '';
  }
}

export async function loadMemory(
  projectRoot: string,
  opts?: { recentDays?: number; maxBytes?: number },
): Promise<MemoryContext> {
  if (!projectRoot) {
    return { index: '', recent: '', agents: '' };
  }

  const memoryDir = join(projectRoot, 'memory');

  const index = await readTextOrEmpty(join(memoryDir, 'MEMORY.md'));
  const agents = await readTextOrEmpty(join(projectRoot, 'AGENTS.md'));

  const recentDays = Math.max(1, Math.floor(opts?.recentDays ?? 3));
  const maxBytes = Math.max(1, Math.floor(opts?.maxBytes ?? 20000));
  // maxBytes 为总预算，按 recentDays 均分到每份日记（按字符截断）。
  const perFileChars = Math.max(1, Math.floor(maxBytes / recentDays));

  let recent = '';
  try {
    const names = await readdir(memoryDir);
    const diaryNames = names
      .filter((name) => DIARY_RE.test(name))
      // YYYY-MM-DD 字典序即时间序，倒序取最近。
      .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));

    const parts: string[] = [];
    for (const name of diaryNames.slice(0, recentDays)) {
      const content = await readTextOrEmpty(join(memoryDir, name));
      if (content) {
        parts.push(content.slice(0, perFileChars));
      }
    }
    recent = parts.join('\n\n');
  } catch {
    recent = '';
  }

  return { index, recent, agents };
}
