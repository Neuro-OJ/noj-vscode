import type { Memento } from "vscode";
import type { Domain, SelectedProblem } from "../types";

export function createProblemSelectionState(
  storage: Pick<Memento, "get" | "update">,
) {
  // 延迟到达的 Memento 快照可能包含本宿主已经更新过的旧值。
  const domains = new Map<string, Domain>();
  const selections = new Map<string, SelectedProblem>();

  return {
    getDomain(scope: string): Domain | undefined {
      const key = `neuroOj.domain:${scope}`;
      return domains.get(key) ?? storage.get<Domain>(key);
    },
    async setDomain(scope: string, domain: Domain): Promise<void> {
      const key = `neuroOj.domain:${scope}`;
      await storage.update(key, domain);
      domains.set(key, domain);
    },
    getSelectedProblem(
      scope: string,
      slug: string,
    ): SelectedProblem | undefined {
      const key = `neuroOj.selectedProblem:${scope}:${slug}`;
      return selections.get(key) ?? storage.get<SelectedProblem>(key);
    },
    async setSelectedProblem(
      scope: string,
      slug: string,
      selected: SelectedProblem,
    ): Promise<void> {
      const key = `neuroOj.selectedProblem:${scope}:${slug}`;
      await storage.update(key, selected);
      selections.set(key, selected);
    },
  };
}
