const form = document.getElementById('passkey');
const input = document.getElementById('setup-code');
const note = document.getElementById('signin-note');
const status = document.getElementById('signin-status');
const submit = document.getElementById('submit');
const create = document.getElementById('create-passkey');
const googleStart = document.getElementById('google-start');
const mode = document.body.dataset.mode;
const params = new URLSearchParams(location.search);
const invite = new URLSearchParams(location.hash.slice(1)).get('invite') ?? undefined;
if (invite) {
  if (mode !== 'google') googleStart.hidden = true;
  history.replaceState(null, '', '/');
}

async function post(operation, body) {
  const response = await fetch(`/auth/passkey/${operation}`, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
  });
  if (response.status === 429) throw new Error('Too many sign-up attempts. Try again in a minute.');
  if (!response.ok) throw new Error('Passkey sign-in could not be completed. Check your setup code or try again.');
  return response.status === 204 ? undefined : response.json();
}

if (!googleStart.hidden) {
  const startButton = googleStart.querySelector('button');

  if (params.get('google') === 'retry') status.textContent = 'Google sign-in expired or could not be completed. Try again.';

  googleStart.addEventListener('submit', async event => {
    event.preventDefault();
    startButton.disabled = true;
    status.textContent = 'Opening Google sign-in…';
    try {
      const response = await fetch('/auth/google/start', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: {'content-type': 'application/json'}, body: JSON.stringify({workspace: params.get('workspace')}),
      });
      if (response.status === 429) {
        status.textContent = 'Too many attempts. Try again in a minute.';
        return;
      }
      if (!response.ok) throw new Error();
      const {url} = await response.json();
      location.replace(url);
    } catch {
      status.textContent = 'Could not start Google sign-in. Try again.';
    } finally {
      startButton.disabled = false;
    }
  });
}

if (mode === 'google') {
  note.textContent = googleStart.hidden ? 'Google sign-in is temporarily unavailable.' :
    'Sign in with the Google account linked to BankExpenses.';
} else if (mode !== 'locked') {
  const setup = mode === 'setup';
  const credentials = window.PublicKeyCredential;
  if (!credentials?.parseCreationOptionsFromJSON || !credentials.parseRequestOptionsFromJSON) {
    note.textContent = googleStart.hidden ? 'Open BankExpenses in a current browser with passkey support.' :
      'Sign in with the Google account linked to BankExpenses.';
  } else {
    note.textContent = invite ? 'Create a passkey for your private BankExpenses account.'
      : setup ? 'Create your personal passkey using the code from the Windows launcher.'
      : googleStart.hidden ? 'Sign in or create a passkey for your own spending summary.' : 'Sign in to your spending summary.';
    document.getElementById('setup').hidden = !setup;
    input.required = setup;
    if (setup || invite) submit.textContent = 'Create my passkey';
    create.hidden = Boolean(setup || invite);
    form.hidden = false;
    submit.disabled = create.disabled = false;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const signup = event.submitter === create ? true : undefined;
      submit.disabled = create.disabled = true;
      status.textContent = 'Waiting for passkey confirmation…';
      const code = setup ? input.value.trim() : undefined;
      try {
        const {publicKey, register} = await post('options', {code, invite, signup});
        const passkey = register
          ? await navigator.credentials.create({publicKey: credentials.parseCreationOptionsFromJSON(publicKey)})
          : await navigator.credentials.get({publicKey: credentials.parseRequestOptionsFromJSON(publicKey)});
        await post('verify', {response: passkey, code, invite, signup});
        input.value = '';
        const workspace = params.get('workspace');
        location.replace(!register && workspace ? `/?${new URLSearchParams({workspace})}` : '/');
      } catch (error) {
        status.textContent = error.name === 'NotAllowedError' ? 'Passkey confirmation was canceled or unavailable.'
          : error.message;
      } finally {
        submit.disabled = create.disabled = false;
      }
    });
  }
}
