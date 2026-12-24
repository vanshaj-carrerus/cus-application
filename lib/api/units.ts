import { z } from "zod";

/** Departments and teams in a request body. Whether they exist, and whether the sender may use them, is checked in orgService. */
export const unitsSchema = z.strictObject({
  departmentIds: z.array(z.string().max(40)).max(200),
  teamIds: z.array(z.string().max(40)).max(500),
});
