import app from '../server.ts';

export const config = {
  maxDuration: 300,
  api: {
    bodyParser: false,
  },
};

export default app;
