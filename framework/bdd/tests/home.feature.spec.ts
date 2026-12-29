import { test } from '../fixtures/test';
import { featureTests } from '../framework/bdd';
import { homeSteps } from '../steps/home.steps';

featureTests(test, 'features/home.feature', homeSteps);
