import { Router } from 'express';
import * as webauthnController from '../controllers/webauthnController.js';
import { authenticate } from '../middleware/auth.js';

const router = Router();

// Public endpoints
router.post('/auth-options', webauthnController.getAuthenticationOptions);
router.post('/verify-auth', webauthnController.verifyAuthentication);

// Protected endpoints
router.post('/reg-options', authenticate, webauthnController.getRegistrationOptions);
router.post('/verify-reg', authenticate, webauthnController.verifyRegistration);
router.get('/credentials', authenticate, webauthnController.listCredentials);
router.delete('/credentials/:credentialId', authenticate, webauthnController.deleteCredential);
router.get('/has-passkeys', authenticate, webauthnController.checkHasPasskeys);

export default router;
