import { and, eq } from 'drizzle-orm';
import type { NextFunction, Response } from 'express';
import { db } from '../db/index.ts';
import { managerLocationAssignments, parkingLocations } from '../db/schema.ts';
import type { AuthRequest } from '../middleware/auth.ts';

/**
 * Resolves the facilities a request may operate on:
 * - a real admin session (not previewing another role) sees every facility;
 * - a parking manager sees only active assignments;
 * - anyone else sees nothing.
 */
export async function resolveAssignedLocationIds(req: AuthRequest): Promise<number[]> {
  if (!req.profile || !req.effectiveRole) return [];

  if (req.profile.role === 'admin' && req.effectiveRole === 'admin') {
    const rows = await db.select({ id: parkingLocations.id }).from(parkingLocations);
    return rows.map((row) => row.id);
  }

  if (req.effectiveRole !== 'parking_manager') return [];

  const rows = await db
    .select({ locationId: managerLocationAssignments.locationId })
    .from(managerLocationAssignments)
    .where(
      and(
        eq(managerLocationAssignments.managerProfileId, req.profile.id),
        eq(managerLocationAssignments.active, true)
      )
    );
  return rows.map((row) => row.locationId);
}

/** Express middleware that attaches `req.assignedLocationIds`. */
export async function attachAssignedLocationScope(
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    req.assignedLocationIds = await resolveAssignedLocationIds(req);
    next();
  } catch (error) {
    next(error);
  }
}

export function isLocationAssigned(req: AuthRequest, locationId: number): boolean {
  return (req.assignedLocationIds || []).includes(locationId);
}
