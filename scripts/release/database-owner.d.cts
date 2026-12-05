export function createOwnerToken(persistent: boolean): string;
export function ownerIsAlive(row: { process_id: number; token: string }): boolean;
