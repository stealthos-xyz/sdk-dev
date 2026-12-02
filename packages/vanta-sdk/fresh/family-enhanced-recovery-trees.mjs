/** Rebuildable public append-only trees. Private lookup values never leave this
 * index. Historical paths use prefix counts captured at a shared checkpoint.
 */
import { buildPoseidon } from "#vanta-circom-crypto";

export const ENHANCED_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const DEPTH = 32;
const CAPACITY = 2 ** DEPTH;
const ZERO_ZERO = 0x2098f5fb9e239eab3ceac3f27b81e481dc3124d55ffed523a839ee8446b64864n;
export const enhancedFieldHex = value => `0x${BigInt(value).toString(16).padStart(64, "0")}`;
const fail = message => { throw Error(`Enhanced public tree: ${message}.`); };
function field(value) {
  if (typeof value !== "bigint" && (typeof value !== "string" ||
      !/^(?:0|[1-9][0-9]*|0x[0-9a-f]{64})$/u.test(value))) fail("invalid field");
  const n = BigInt(value);
  if (n < 0n || n >= ENHANCED_FIELD) fail("field out of range");
  return n;
}

export async function createEnhancedPublicTrees() {
  const poseidon = await buildPoseidon();
  const hash = (left, right) => poseidon.F.toObject(poseidon([left, right]));
  if (hash(0n, 0n) !== ZERO_ZERO) fail("Poseidon parameters differ from the contract");
  const zeros = [0n];
  for (let level = 0; level < DEPTH; level++) zeros.push(hash(zeros[level], zeros[level]));

  function tree(sentinel) {
    const nodes = Array.from({ length: DEPTH + 1 }, () => new Map());
    const locations = new Map();
    let count = 0;
    const prefix = (value, minimum = 0) => {
      if (!Number.isSafeInteger(value) || value < minimum || value > count) fail("invalid prefix count");
      return value;
    };
    function append(value, expectedIndex = count) {
      const leaf = field(value);
      if (expectedIndex !== count || count >= CAPACITY || locations.has(leaf.toString()) ||
          (leaf === 0n && (!sentinel || count !== 0))) fail("invalid append order or duplicate leaf");
      let cursor = count, node = leaf;
      locations.set(leaf.toString(), count++);
      nodes[0].set(cursor, node);
      for (let level = 0; level < DEPTH; level++) {
        const isRight = cursor % 2 === 1;
        const sibling = nodes[level].get(isRight ? cursor - 1 : cursor + 1) ?? zeros[level];
        node = isRight ? hash(sibling, node) : hash(node, sibling);
        cursor = Math.floor(cursor / 2);
        nodes[level + 1].set(cursor, node);
      }
      return count - 1;
    }
    function subtree(level, index, atCount) {
      const size = 2 ** level, start = index * size;
      if (start >= atCount) return zeros[level];
      // A completed subtree cannot change when later leaves are appended.
      if (start + size <= atCount) return nodes[level].get(index) ?? fail("missing complete subtree");
      return hash(subtree(level - 1, index * 2, atCount), subtree(level - 1, index * 2 + 1, atCount));
    }
    if (sentinel) append(0n);
    return Object.freeze({
      get count() { return count; },
      append,
      root(atCount = count) { return enhancedFieldHex(subtree(DEPTH, 0, prefix(atCount))); },
      path(value, atCount = count) {
        const leaf = field(value), index = locations.get(leaf.toString());
        prefix(atCount);
        if (index === undefined || index >= atCount) fail("leaf is absent from this checkpoint");
        let cursor = index;
        const siblings = [];
        for (let level = 0; level < DEPTH; level++) {
          const sibling = cursor % 2 ? cursor - 1 : cursor + 1;
          siblings.push(enhancedFieldHex(subtree(level, sibling, atCount)));
          cursor = Math.floor(cursor / 2);
        }
        return Object.freeze({ index: String(index), siblings: Object.freeze(siblings) });
      },
    });
  }
  return Object.freeze({ reservations: tree(false), spentClaims: tree(true) });
}
