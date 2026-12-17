export interface PlannedPart {
  partNumber: number;
  /** Expected size in bytes of this part. */
  size: number;
}

export interface PartPlan {
  partCount: number;
  parts: PlannedPart[];
}

/**
 * Splits a file of `size` bytes into parts of `partSize` bytes; the last part
 * carries the remainder.
 */
export function computePartPlan(size: number, partSize: number): PartPlan {
  const partCount = Math.ceil(size / partSize);
  const parts = Array.from({ length: partCount }, (_, index) => ({
    partNumber: index + 1,
    size: index < partCount - 1 ? partSize : size - partSize * (partCount - 1),
  }));
  return { partCount, parts };
}
