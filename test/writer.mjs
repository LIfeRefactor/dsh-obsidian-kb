import { saveVaultNote } from '../vault.js';
if (process.send) {
  process.once('message', options => {
    try {
      const { revision } = saveVaultNote(options);
      process.send({ ok: true, revision });
    } catch (error) {
      process.send({ ok: false, error: error.message });
    }
  });
  process.send('ready');
}
