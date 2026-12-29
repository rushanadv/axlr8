import './phone.css';

/** What a phone gets in place of the game. */
export function askForPc(): void {
  const page = document.createElement('section');
  page.className = 'pc';
  const title = document.createElement('h1');
  title.textContent = 'Please switch to a PC';
  const why = document.createElement('p');
  why.textContent = 'You walk to the car, start it and drive it with a keyboard and mouse. Open axlr8.top on a computer to play.';
  const actions = document.createElement('div');
  const send = document.createElement('button');
  send.type = 'button';
  send.textContent = 'Send me the link';
  send.addEventListener('click', async () => {
    const url = new URL('./', location.href).href;
    try {
      if (navigator.share) await navigator.share({ title: 'axlr8', url });
      else {
        await navigator.clipboard.writeText(url);
        send.textContent = 'Link copied';
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') send.textContent = 'Type in axlr8.top';
    }
  });
  const back = document.createElement('a');
  back.href = './index.html';
  back.textContent = 'Main page';
  actions.append(send, back);
  page.append(title, why, actions);
  document.getElementById('loading')?.remove();
  document.getElementById('osm-credit')?.remove();
  document.body.append(page);
}
