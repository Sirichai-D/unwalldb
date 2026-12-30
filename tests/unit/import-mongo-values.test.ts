import { describe, it, expect } from 'vitest';
import { ImportWizardService } from '../../src/main/services/wizard/import-wizard-service';

describe('MongoDB import: what is sent to the server', () => {
  const run = async (mode: string, keys: string[], hasObjectIds = false) => {
    const commands: any[] = [];
    const adapter = {
      query: async (text: string) => {
        const command = JSON.parse(text);
        commands.push(command);
        return { rows: [{ n: 1, cursor: { firstBatch: command.find && hasObjectIds ? [{}] : [] } }] };
      },
    };
    const session = { profile: { dialect: 'mongodb' }, adapter };
    const service = new ImportWizardService(
      { getSession: () => session, getSessionFor: () => session } as any,
      { append: () => {}, getLogDirectory: () => 'tests/fixtures/temp_mongo_logs' } as any
    );
    const result = await service.importData({
      sessionId: 's', database: 'd', targetTable: 'items', format: 'csv', mode,
      rawContent: '_id,active\na1,TRUE\n', fieldNameRow: 1, firstDataRow: 2, delimiter: ',',
      mappings: [
        { sourceField: '_id', targetField: '_id', dataType: 'OBJECTID', isPrimaryKey: keys.includes('_id'), skip: false },
        { sourceField: 'active', targetField: 'active', dataType: 'BOOLEAN', isPrimaryKey: keys.includes('active'), skip: false },
      ],
    } as any);
    return { result, commands };
  };

  it('sends true/false of a boolean field as a boolean', async () => {
    const { commands } = await run('append', []);
    expect(commands.find((c) => c.insert).documents).toEqual([{ _id: 'a1', active: true }]);
  });

  it('refuses a key on _id when the collection holds ObjectIds, before writing anything', async () => {
    const { result, commands } = await run('append_update', ['_id'], true);
    expect(result.success).toBe(false);
    expect(commands.some((c) => c.update || c.insert || c.delete)).toBe(false);
  });

  it('still updates by _id where _id is text', async () => {
    const { commands } = await run('append_update', ['_id']);
    expect(commands.some((c) => c.update)).toBe(true);
  });
});
