import * as webauthnService from '../services/webauthnService.js';
import jwt from 'jsonwebtoken';

export async function getRegistrationOptions(req, res, next) {
  try {
    const { userId } = req.user;
    const options = await webauthnService.getRegistrationOptions(userId);
    res.json(options);
  } catch (err) {
    next(err);
  }
}

export async function verifyRegistration(req, res, next) {
  try {
    const { userId } = req.user;
    const { challengeKey, response, nickname } = req.body;

    await webauthnService.verifyRegistration(userId, challengeKey, response, nickname);
    res.json({ message: 'Passkey registered successfully' });
  } catch (err) {
    next(err);
  }
}

export async function getAuthenticationOptions(req, res, next) {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    const options = await webauthnService.getAuthenticationOptions(email);
    res.json(options);
  } catch (err) {
    next(err);
  }
}

export async function verifyAuthentication(req, res, next) {
  try {
    const { challengeKey, response } = req.body;

    const user = await webauthnService.verifyAuthentication(challengeKey, response);

    const token = jwt.sign(
      { sub: user.userId },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
    );

    const { passwordHash, ...userWithoutPassword } = user;
    res.json({ token, user: userWithoutPassword });
  } catch (err) {
    next(err);
  }
}

export async function listCredentials(req, res, next) {
  try {
    const { userId } = req.user;
    const credentials = await webauthnService.listCredentials(userId);
    res.json(credentials);
  } catch (err) {
    next(err);
  }
}

export async function deleteCredential(req, res, next) {
  try {
    const { userId } = req.user;
    const { credentialId } = req.params;

    await webauthnService.deleteCredential(credentialId, userId);
    res.json({ message: 'Credential deleted' });
  } catch (err) {
    next(err);
  }
}

export async function checkHasPasskeys(req, res, next) {
  try {
    const { userId } = req.user;
    const hasPasskeys = await webauthnService.hasPasskeys(userId);
    res.json({ hasPasskeys });
  } catch (err) {
    next(err);
  }
}
