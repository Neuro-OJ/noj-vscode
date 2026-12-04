import assert from "node:assert/strict";
import test from "node:test";
import { createProblemSelectionState } from "../../main/problems/selectionState";
import type { Domain, SelectedProblem } from "../../main/types";

test("切域和选题后以本宿主写入的状态为准，保留其他范围的选择", async () => {
  const firstDomain: Domain = {
    id: "a",
    slug: "school-a",
    name: "School A",
    status: "active",
  };
  const secondDomain: Domain = {
    id: "b",
    slug: "school-b",
    name: "School B",
    status: "active",
  };
  const firstProblem: SelectedProblem = {
    id: "shared-problem",
    displayId: "main:1001",
    title: "共享题目",
    versionId: "v1",
    version: 1,
  };
  const secondProblem = { ...firstProblem, versionId: "v2", version: 2 };
  const scope = "https://a.example:u1";
  const otherAccount = "https://a.example:u2";
  const otherServer = "https://b.example:u1";
  const original = new Map<string, unknown>([
    [`neuroOj.domain:${scope}`, firstDomain],
    [`neuroOj.selectedProblem:${scope}:school-a`, firstProblem],
    [`neuroOj.selectedProblem:${scope}:school-b`, firstProblem],
    [`neuroOj.domain:${otherAccount}`, firstDomain],
    [`neuroOj.domain:${otherServer}`, firstDomain],
  ]);
  let snapshot = new Map(original);
  const state = createProblemSelectionState({
    get: <T>(key: string) => snapshot.get(key) as T,
    async update(key, value) {
      snapshot.set(key, value);
    },
  });

  assert.equal(state.getDomain(scope), firstDomain);
  assert.equal(state.getSelectedProblem(scope, "school-a"), firstProblem);
  await state.setDomain(scope, secondDomain);
  await state.setSelectedProblem(scope, "school-b", secondProblem);
  assert.equal(snapshot.get(`neuroOj.domain:${scope}`), secondDomain);
  assert.equal(
    snapshot.get(`neuroOj.selectedProblem:${scope}:school-b`),
    secondProblem,
  );

  snapshot = original;
  assert.equal(state.getDomain(scope), secondDomain);
  assert.equal(state.getSelectedProblem(scope, "school-b"), secondProblem);
  assert.equal(state.getSelectedProblem(scope, "school-a"), firstProblem);
  assert.equal(state.getDomain(otherAccount), firstDomain);
  assert.equal(state.getDomain(otherServer), firstDomain);
  assert.equal(state.getSelectedProblem(otherAccount, "school-b"), undefined);
});
