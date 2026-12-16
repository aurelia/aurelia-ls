import Aurelia from 'aurelia';
import { RepairDesk } from './repair-desk';
import './style.css';

await Aurelia.app({ host: document.querySelector('repair-desk'), component: RepairDesk }).start();
