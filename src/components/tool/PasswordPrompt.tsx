import { useEffect, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import type { FileListApi } from '../../hooks/useFileList';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Field, TextInput } from '../ui/Form';

/** Asks for the passwords of the locked files, one file after the other. */
export function PasswordPrompt({ files }: { files: FileListApi }) {
  // Stays with a file until it is open, also while its password is checked and when an earlier file turns out to be locked.
  const askedFor = useRef<string | undefined>(undefined);
  const locked = files.entries.find((e) => e.id === askedFor.current && (e.status === 'locked' || e.status === 'checking')) ?? files.entries.find((e) => e.status === 'locked');
  askedFor.current = locked?.id;
  const checking = locked?.status === 'checking';

  const [password, setPassword] = useState('');
  const field = useRef<HTMLInputElement>(null);
  // Another file or a wrong password: start again with an empty field.
  useEffect(() => {
    if (checking) return;
    setPassword('');
    field.current?.focus();
  }, [locked?.id, checking]);

  const removeFile = () => locked && files.remove(locked.id);
  return (
    <Dialog
      open={!!locked}
      onClose={removeFile}
      title="Password required"
      description={`“${locked?.name}” is protected. Enter its password to open it.`}
      footer={
        <>
          <Button variant="secondary" onClick={removeFile}>
            Remove file
          </Button>
          <Button variant="primary" type="submit" form="pdf-password-form" loading={checking} disabled={!password}>
            Open
          </Button>
        </>
      }
    >
      <form
        id="pdf-password-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (locked && password && !checking) files.unlock(locked.id, password);
        }}
        className="space-y-3"
      >
        <Field label="Password" htmlFor="pdf-password" error={locked?.error ?? null}>
          <TextInput ref={field} id="pdf-password" type="password" autoComplete="off" data-autofocus readOnly={checking} value={password} onChange={(e) => setPassword(e.target.value)} invalid={!!locked?.error} />
        </Field>
        <p className="flex items-start gap-2 text-[12.5px] text-fg-subtle">
          <KeyRound size={14} className="mt-0.5 shrink-0" aria-hidden />
          The password is used only on this device to open the file. It is never stored or sent anywhere.
        </p>
      </form>
    </Dialog>
  );
}
