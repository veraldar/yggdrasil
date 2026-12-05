/** Face-cell swaps. An expression made only of texture-transform binds moves the face atlas to another
 *  cell; it cannot blend — half its weight shows half the shift, a mosaic of two cells (the mood queue's
 *  250 ms fade showed it, 3d-runtime films). The player makes such expressions binary (VRM isBinary: on
 *  above 0.5), so a fade swaps the cell at its middle. Pure: reads the glTF JSON (VRMC_vrm). */
type ExpressionJson = {
  isBinary?: boolean;
  morphTargetBinds?: unknown[];
  materialColorBinds?: unknown[];
  textureTransformBinds?: unknown[];
};
type VrmJson = {
  extensions?: {
    VRMC_vrm?: {
      expressions?: {
        preset?: Record<string, ExpressionJson>;
        custom?: Record<string, ExpressionJson>;
      };
    };
  };
};

/** Names of the expressions that are cell swaps and not already binary. */
export function cellSwapNames(json: unknown): string[] {
  const ex = (json as VrmJson | null | undefined)?.extensions?.VRMC_vrm?.expressions;
  const out: string[] = [];
  if (!ex) return out;
  for (const group of [ex.preset ?? {}, ex.custom ?? {}])
    for (const [name, e] of Object.entries(group)) {
      if (!e || e.isBinary) continue;
      if (!e.textureTransformBinds?.length) continue;
      if (e.morphTargetBinds?.length || e.materialColorBinds?.length) continue;
      out.push(name);
    }
  return out;
}
