/** The validation report, only while it is about the text on screen (another policy may have been opened since). */
export const currentReport = <T>(
  report: T | undefined,
  validated: { cedar: string } | undefined,
  cedar: string,
): T | undefined => (validated?.cedar === cedar ? report : undefined);
