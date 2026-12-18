const command = document.querySelector('#install-command code');
const copy = document.querySelector('.copy-command');
const status = document.querySelector('#copy-status');

if (command && copy && status && navigator.clipboard?.writeText) {
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(command.textContent.trim());
      status.textContent = 'Command copied.';
    } catch {
      status.textContent = 'Select the command and copy it manually.';
    }
  });
}
