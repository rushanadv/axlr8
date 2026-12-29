import { isPhone } from './device';

if (isPhone()) void import('./phone').then((m) => m.askForPc());
else void import('./main');
