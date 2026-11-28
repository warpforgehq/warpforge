import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createRef } from "react";

import { SessionChat } from ".";
import type { TaskInfo } from "../../protocol";
import type { ComposerHandle } from "../Composer";

export function renderSessionChat(task: TaskInfo) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SessionChat
        activity={null}
        active
        agents={[]}
        commands={[]}
        composerRef={createRef<ComposerHandle>()}
        files={[]}
        filesLoading={false}
        imageSupported={false}
        onOpenFile={() => {}}
        onOpenFileDiff={() => {}}
        onOpenTask={() => {}}
        resolveFilePath={() => null}
        task={task}
        updates={[]}
      />
    </QueryClientProvider>,
  );
}
