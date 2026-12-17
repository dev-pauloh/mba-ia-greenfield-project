import { computePartPlan } from './part-plan.util';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

describe('computePartPlan', () => {
  it('should split an exact multiple into equal parts', () => {
    const plan = computePartPlan(10 * MIB, 5 * MIB);

    expect(plan.partCount).toBe(2);
    expect(plan.parts).toEqual([
      { partNumber: 1, size: 5 * MIB },
      { partNumber: 2, size: 5 * MIB },
    ]);
  });

  it('should put the remainder in the last part', () => {
    const plan = computePartPlan(12 * MIB, 5 * MIB);

    expect(plan.partCount).toBe(3);
    expect(plan.parts.map((p) => p.size)).toEqual([5 * MIB, 5 * MIB, 2 * MIB]);
  });

  it('should plan a single part for a file smaller than one part', () => {
    const plan = computePartPlan(1234, 5 * MIB);

    expect(plan.partCount).toBe(1);
    expect(plan.parts).toEqual([{ partNumber: 1, size: 1234 }]);
  });

  it('should plan a single full part when the size equals the part size', () => {
    const plan = computePartPlan(5 * MIB, 5 * MIB);

    expect(plan.parts).toEqual([{ partNumber: 1, size: 5 * MIB }]);
  });

  it('should plan 160 parts for 10 GiB at the default 64 MiB part size', () => {
    const plan = computePartPlan(10 * GIB, 64 * MIB);

    expect(plan.partCount).toBe(160);
    expect(plan.parts).toHaveLength(160);
    expect(plan.parts.at(-1)).toEqual({ partNumber: 160, size: 64 * MIB });
  });

  it('should number parts from 1 and add up to the file size', () => {
    const size = 10 * GIB - 12345;
    const plan = computePartPlan(size, 64 * MIB);

    expect(plan.parts.map((p) => p.partNumber)).toEqual(
      Array.from({ length: plan.partCount }, (_, i) => i + 1),
    );
    expect(plan.parts.reduce((total, p) => total + p.size, 0)).toBe(size);
  });
});
