import {calendarCoverage} from '../api/_market-calendar.js';
const {through,covered}=calendarCoverage();
if(!covered)throw Error('NSE cash market calendar must cover '+through);
console.log('NSE calendar coverage checked through '+through);
