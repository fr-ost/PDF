/**
 * Common layout for every tool: header, file intake, workspace, options
 * panel with the primary action, progress, errors and results.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, FolderOpen, X } from 'lucide-react';
import { CATEGORY_INFO, type ToolDefinition } from '../../features/registry';
import { accentStyle } from '../../features/categories';
import { prefersReducedMotion, routeHref, setLeaveGuard } from '../../app/router';
import type { FileListApi } from '../../hooks/useFileList';
import { ACCEPT_ATTR } from '../../services/file-service/files';
import { useFocusOnStep } from '../../hooks/useFocus';
import type { TaskStatus } from '../../hooks/useTask';
import { Button } from '../ui/Button';
import { cn } from '../../utils/cn';
import { Card } from '../ui/Card';
import { Alert } from '../ui/Feedback';
import { Dropzone } from './Dropzone';
import { PasswordPrompt } from './PasswordPrompt';
import { ErrorPanel, PasswordNote, TaskProgress } from './TaskPanels';

export interface TaskView {
  status: TaskStatus;
  progress: number | null;
  label?: string;
  error?: unknown;
  cancel: () => void;
  reset: () => void;
}

const IDLE_TASK: TaskView = { status: 'idle', progress: null, cancel: () => undefined, reset: () => undefined };

export interface PrimaryAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  hint?: ReactNode;
  tone?: 'primary' | 'danger';
}

/** What a tool for one file works on, and the way to another one. */
function OpenFile({ name, disabled, onFile }: { name: string; disabled: boolean; onFile: (file: File) => void }) {
  const chooser = useRef<HTMLInputElement>(null);
  return (
    <div className="mt-1 flex h-5 min-w-0 items-center gap-1 text-sm" data-testid="open-file">
      <p className="truncate font-medium">{name}</p>
      <Button size="sm" variant="ghost" icon={FolderOpen} className="shrink-0" onClick={() => chooser.current?.click()} disabled={disabled}>
        Open another PDF
      </Button>
      <input
        ref={chooser}
        type="file"
        accept={ACCEPT_ATTR.pdf}
        className="hidden"
        aria-label="Open another PDF"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) onFile(file);
        }}
      />
    </div>
  );
}

function ToolHeader({ tool, file }: { tool: ToolDefinition; file?: ReactNode }) {
  const Icon = tool.icon;
  return (
    <header className="enter flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between" style={accentStyle(tool.category)}>
      <div className="flex min-w-0 items-start gap-4">
        <div className="relative shrink-0">
          <div aria-hidden className="absolute inset-0 rounded-2xl bg-[linear-gradient(135deg,var(--c1),var(--c2))] opacity-45 blur-xl" />
          <div className="relative flex h-12 w-12 items-center justify-center rounded-2xl bg-[linear-gradient(135deg,var(--c1),var(--c2))] text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.3)] ring-1 ring-white/15">
            <Icon size={22} aria-hidden />
          </div>
        </div>
        <div className="min-w-0">
          <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-xs font-medium text-fg-subtle">
            <a href={routeHref({ name: 'category', category: tool.category })} className="transition-colors hover:text-fg">
              {CATEGORY_INFO[tool.category].title}
            </a>
            <ChevronRight size={12} aria-hidden />
            <span aria-current="page">{tool.name}</span>
          </nav>
          <h1 className="display mt-0.5 text-[26px] leading-tight">{tool.name}</h1>
          {file ?? <p className="mt-1 text-sm text-fg-muted">{tool.description}</p>}
        </div>
      </div>
      <p className="inline-flex shrink-0 items-center gap-2 self-start rounded-full border border-line bg-surface/80 px-3 py-1.5 text-xs font-medium text-fg-muted shadow-card sm:self-auto">
        <span className="live-dot" aria-hidden /> Private · nothing uploaded
      </p>
    </header>
  );
}

/**
 * Keeps the options panel within the visible part of the viewport (from its
 * current top edge, or the sticky offset once scrolled) so the primary action
 * is never pushed below the fold; the options scroll inside the panel instead.
 */
function useFitToViewport(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = Math.max(24, el.getBoundingClientRect().top);
      el.style.setProperty('--panel-max', `${Math.round(Math.max(320, window.innerHeight - top - 24))}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    el.addEventListener('animationend', schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      el.removeEventListener('animationend', schedule);
    };
  }, [ref, active]);
}

/** What someone should know about the chosen files. */
function Notices({ tool, files, showResult }: { tool: ToolDefinition; files: FileListApi; showResult: boolean }) {
  const signed = files.entries.filter((e) => e.signed);
  const which = files.entries.length === 1 ? 'This PDF is' : signed.length === 1 ? `“${signed[0]!.name}” is` : `${signed.length} of these PDFs are`;
  return (
    <>
      {files.rejections.length > 0 ? (
        <Alert
          tone="warning"
          className="mt-5"
          title={files.rejections.length === 1 ? `“${files.rejections[0]!.name}” was not added` : `${files.rejections.length} files were not added`}
          action={<Button size="sm" variant="ghost" icon={X} onClick={files.dismissRejections} aria-label="Dismiss" />}
        >
          <ul className="space-y-0.5">
            {files.rejections.slice(0, 5).map((r, i) => (
              <li key={i}>
                {files.rejections.length > 1 ? <strong className="font-medium text-fg">{r.name}: </strong> : null}
                {r.reason}
              </li>
            ))}
            {files.rejections.length > 5 ? <li>And {files.rejections.length - 5} more.</li> : null}
          </ul>
        </Alert>
      ) : null}
      {!tool.readOnly && signed.length > 0 && !showResult ? (
        <Alert tone="warning" className="mt-5" title={`${which} digitally signed`} data-testid="signed-warning">
          Any change creates a new file, and the existing digital signatures will no longer be valid in it. Your signed {signed.length > 1 ? 'originals stay' : 'original stays'} untouched.
        </Alert>
      ) : null}
      {files.entries.some((e) => e.large) && !showResult ? (
        <Alert tone="info" className="mt-5" title="Large file">
          Large documents can take a while and use a lot of memory. Keep this tab open until processing finishes.
        </Alert>
      ) : null}
    </>
  );
}

export function ToolShell({
  tool,
  files,
  task,
  children,
  options,
  primary,
  result,
  emptyHint,
  onRetry,
  intake,
  layout = 'split',
  leaveMessage = 'Your selected files and changes in this tool will be discarded.',
}: {
  tool: ToolDefinition;
  files: FileListApi;
  task?: TaskView;
  children: ReactNode;
  options?: ReactNode;
  primary?: PrimaryAction;
  result?: ReactNode;
  emptyHint?: ReactNode;
  onRetry?: () => void;
  /** Replaces the default dropzone shown before any file is added. */
  intake?: ReactNode;
  /** `full`: the tool lays out its own workspace (no options panel). `workspace`: it also fills the window. */
  layout?: 'split' | 'full' | 'workspace';
  /** What is lost when the tool is left while files are open. Null if that is nothing. */
  leaveMessage?: string | null;
}) {
  task ??= IDLE_TASK;
  const hasFiles = files.entries.length > 0;
  const showResult = task.status === 'success' && !!result;
  // Tools for one file have nothing to work on when that file can't be opened.
  const unreadable = tool.multiple ? undefined : files.entries.find((e) => e.status === 'error');
  const working = hasFiles && !showResult && !unreadable;
  const asideRef = useRef<HTMLElement>(null);
  useFitToViewport(asideRef, working && layout === 'split');
  const footer = task.status === 'error' || task.status === 'running' || !!primary;
  const footerRef = useRef<HTMLDivElement>(null);
  const [footerInView, setFooterInView] = useState(true);
  useEffect(() => {
    const el = footerRef.current;
    if (!el || !working || layout !== 'split') return;
    const observer = new IntersectionObserver(([item]) => setFooterInView(!!item?.isIntersecting), { rootMargin: '0px 0px -8px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [working, layout, footer]);
  // When the last file is removed, its job ends and its error goes: the panel that shows them is gone too.
  const { reset } = task;
  const orphaned = !hasFiles && task.status !== 'idle';
  useEffect(() => {
    if (orphaned) reset();
  }, [orphaned, reset]);
  const floating = !footerInView && footer && working && layout === 'split';
  // Shown once: in the panel or, while the panel is out of view, in the floating bar.
  const progress =
    task.status === 'running' ? (
      <TaskProgress progress={task.progress} label={task.label} onCancel={task.cancel} />
    ) : task.status === 'error' ? (
      <ErrorPanel error={task.error} onRetry={onRetry ?? primary?.onClick} onReplace={tool.multiple ? undefined : files.clear} onDismiss={task.reset} />
    ) : null;
  // They make the panel taller: keep all of it in view.
  const grown = !!progress && !floating;
  useEffect(() => {
    if (grown) footerRef.current?.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
  }, [grown]);

  // Each step of the work replaces the one before it, often together with the focused button.
  const step = showResult ? 'result' : !hasFiles ? 'empty' : unreadable ? 'unreadable' : task.status;
  const viewRef = useRef<HTMLDivElement>(null);
  const floatingRef = useRef<HTMLElement>(null);
  useFocusOnStep(step, (before) => (before === 'empty' ? null : (floatingRef.current ?? footerRef.current)) ?? viewRef.current);

  // A finished result has its own guard (see ResultPanel).
  useEffect(() => {
    if (!working || !leaveMessage) return;
    setLeaveGuard(leaveMessage);
    return () => setLeaveGuard(null);
  }, [working, leaveMessage]);

  const openAnother = (file: File): void => {
    reset();
    void files.add([file]);
  };

  const notices = <Notices tool={tool} files={files} showResult={showResult} />;
  if (layout === 'workspace' && working) {
    return (
      <div ref={viewRef} tabIndex={-1} role="group" aria-label={tool.name} data-tool={tool.id} data-workspace className="relative flex h-[calc(100dvh-3.5rem)] flex-col overflow-hidden bg-surface outline-none lg:h-dvh">
        <div className="space-y-2 bg-surface px-3 [&>*]:mt-2">{notices}</div>
        {children}
        <PasswordPrompt files={files} />
      </div>
    );
  }

  return (
    <div className={cn('mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-10', floating && 'pb-28 lg:pb-8')} data-tool={tool.id}>
      <ToolHeader tool={tool} file={working && layout === 'split' && !tool.multiple ? <OpenFile name={files.entries[0]!.name} disabled={task.status === 'running'} onFile={openAnother} /> : undefined} />
      {notices}

      <div ref={viewRef} tabIndex={-1} role="group" aria-label={tool.name} className="mt-6 outline-none">
        {showResult ? (
          result
        ) : !hasFiles ? (
          <div className="enter" style={{ ['--i' as string]: 1 }}>{intake ?? <Dropzone accept={[tool.accepts]} multiple={tool.multiple} onFiles={(f) => void files.add(f)} hint={emptyHint} />}</div>
        ) : unreadable ? (
          <Alert tone="danger" title="This file can’t be opened" action={<Button size="sm" variant="secondary" onClick={files.clear}>Choose another file</Button>}>
            {unreadable.error}
          </Alert>
        ) : layout === 'full' ? (
          <div className="enter" style={{ ['--i' as string]: 1 }}>{children}</div>
        ) : (
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_348px]">
            <div className="enter min-w-0" style={{ ['--i' as string]: 1 }}>{children}</div>
            <aside ref={asideRef} aria-label={`${tool.name} options`} className="enter lg:sticky lg:top-6" style={{ ['--i' as string]: 2 }}>
              {/* On large screens the panel fits the viewport: options scroll inside it and the action stays visible. */}
              <Card className="flex flex-col overflow-hidden lg:max-h-[var(--panel-max,calc(100vh-3rem))]">
                {options ? <div className="scroll-fade min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-5">{options}</div> : null}
                {footer ? (
                <div ref={footerRef} tabIndex={-1} role="group" aria-label={task.status === 'running' ? 'Progress' : tool.name} className="shrink-0 scroll-my-4 space-y-3 border-t border-line bg-surface-2/40 p-5 outline-none first:border-t-0 dark:bg-surface-2/30">
                  {floating ? null : progress}
                  {primary && task.status !== 'running' ? (
                    <>
                      <PasswordNote tool={tool} files={files} />
                      <Button variant={primary.tone === 'danger' ? 'danger' : 'primary'} size="lg" className="w-full" onClick={primary.onClick} disabled={primary.disabled || files.busy} data-testid="primary-action">
                        {primary.label}
                      </Button>
                      {primary.hint ? <p className="text-center text-xs text-fg-subtle">{primary.hint}</p> : null}
                    </>
                  ) : null}
                </div>
                ) : null}
              </Card>
            </aside>
          </div>
        )}
      </div>
      {floating
        ? createPortal(
            // Below lg the options panel comes after the workspace; keep the action within reach.
            <section ref={floatingRef} tabIndex={-1} aria-label={task.status === 'running' ? 'Progress' : tool.name} className="fixed inset-x-0 bottom-0 z-30 animate-pop-in space-y-3 border-t border-line bg-surface px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 outline-none lg:hidden" data-testid="floating-action">
              {progress}
              {primary && task.status !== 'running' ? (
                <>
                  <PasswordNote tool={tool} files={files} />
                  <Button variant={primary.tone === 'danger' ? 'danger' : 'primary'} size="lg" className="w-full" onClick={primary.onClick} disabled={primary.disabled || files.busy}>
                    {primary.label}
                  </Button>
                </>
              ) : null}
            </section>,
            document.body,
          )
        : null}
      <PasswordPrompt files={files} />
    </div>
  );
}
