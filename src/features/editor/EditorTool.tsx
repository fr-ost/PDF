import type { ToolProps } from '../registry';
import { EditorWorkspace } from './EditorWorkspace';

export default function EditorTool(props: ToolProps) {
  return <EditorWorkspace {...props} />;
}
