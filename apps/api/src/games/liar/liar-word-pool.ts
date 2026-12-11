import { randomInt } from "node:crypto";
import { wordGroups } from "./word-groups.js";

export type LiarPrompt = { readonly category: string; readonly word: string };

const prompts: readonly LiarPrompt[] = wordGroups.flatMap(({ category, words }) =>
  words.map(word => ({ category, word })));

export class LiarWordPool {
  private readonly usedWords = new Set<string>();
  private previousWord?: string;

  // 모든 단어를 쓴 다음에도 직전 판의 정답은 첫 추첨에서 제외한다.
  draw(): LiarPrompt {
    if (this.usedWords.size === prompts.length) this.usedWords.clear();
    const available = prompts.filter(({ word }) => word !== this.previousWord && !this.usedWords.has(word));
    const prompt = available[randomInt(available.length)];
    this.usedWords.add(prompt.word);
    this.previousWord = prompt.word;
    return prompt;
  }
}
