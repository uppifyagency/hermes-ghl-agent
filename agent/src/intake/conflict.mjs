export class IntakeConflict extends Error {
  constructor(message, { driveStage = null } = {}) {
    super(message);
    this.name = 'IntakeConflict';
    this.driveStage = driveStage;
  }
}
