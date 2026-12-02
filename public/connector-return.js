const result = document.getElementById('approval-result');
const status = document.getElementById('approval-status');
const address = document.getElementById('approval-address');
const approval = new URL(location.href);
history.replaceState(null, '', approval.pathname);

if (approval.searchParams.has('code') && approval.searchParams.has('state') && !approval.searchParams.has('error')) {
  result.hidden = false;
  address.value = approval.href;
  status.textContent = 'Copy this address and paste it into the BankExpenses connector to finish.';
} else {
  status.textContent = 'ING approval could not be completed. Return to the connector to start again.';
}

document.getElementById('copy-approval').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(address.value);
    status.textContent = 'Copied. Paste the address into your BankExpenses connector.';
  } catch {
    address.select();
    status.textContent = 'Copy the selected address and paste it into your BankExpenses connector.';
  }
});
