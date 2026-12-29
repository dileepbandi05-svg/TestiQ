import { test } from '../fixtures/test';
import { keywordTests } from '../framework/keywords';
import { library } from '../keywords/library';

keywordTests(test, 'keywords/home.csv', library);
