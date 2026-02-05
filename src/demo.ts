
import 'dotenv/config';
import { GeoGebraInstance } from './utils/geogebra-instance';
import logger from './utils/logger';

async function runDemo() {
  console.log('Starting GeoGebra Demo Mode...');
  console.log('This will launch a visible browser window controlled by Puppeteer.');
  
  // Force visible window for demo
  const headless = false;
  
  const instance = new GeoGebraInstance({
    appName: 'classic',
    width: 1024,
    height: 768,
    showMenuBar: true,
    showToolBar: true,
    showAlgebraInput: true
  });

  try {
    console.log('Initializing GeoGebra...');
    await instance.initialize(headless);
    console.log('GeoGebra initialized successfully!');
    
    // Run some example commands
    console.log('Drawing a sample function: f(x) = sin(x) * x');
    await instance.evalCommand('f(x) = sin(x) * x');
    
    console.log('Creating a point A = (2, 2)');
    await instance.evalCommand('A = (2, 2)');
    
    console.log('Demo running. Press Ctrl+C to exit.');
    
    // Keep alive
    await new Promise(() => {});
    
  } catch (error) {
    logger.error('Demo failed:', error);
    process.exit(1);
  }
}

runDemo().catch(console.error);
