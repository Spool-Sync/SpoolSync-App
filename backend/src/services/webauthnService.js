import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// In-memory store for challenges (in production, use Redis with TTL)
const challenges = new Map();

const RP_ID = process.env.RP_ID || 'localhost';
const RP_NAME = process.env.RP_NAME || 'SpoolSync';
const ORIGIN = process.env.WEBAUTHN_ORIGIN || (
  process.env.NODE_ENV === 'production'
    ? `https://${RP_ID}`
    : 'http://localhost:5173'
);

export async function getRegistrationOptions(userId) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { userId },
  });

  // Get existing credentials to exclude them
  const existingCredentials = await prisma.webAuthnCredential.findMany({
    where: { userId },
    select: { credentialId: true },
  });

  const options = generateRegistrationOptions({
    rpID: RP_ID,
    rpName: RP_NAME,
    userID: userId,
    userName: user.email,
    userDisplayName: user.username || user.email,
    attestationType: 'none',
    authenticatorSelection: {
      authenticatorAttachment: 'platform',
      residentKey: 'preferred',
      userVerification: 'preferred',
    },
    excludeCredentials: existingCredentials.map((cred) => ({
      id: Buffer.from(cred.credentialId, 'base64url'),
      type: 'public-key',
    })),
  });

  // Store challenge with TTL (10 minutes in production)
  const challengeKey = `reg_${userId}_${Date.now()}`;
  challenges.set(challengeKey, {
    challenge: options.challenge,
    createdAt: Date.now(),
  });

  // Convert challenge and user ID to base64url for the client
  return {
    ...options,
    challenge: options.challenge.toString('base64url'),
    user: {
      ...options.user,
      id: options.user.id.toString('base64url'),
    },
    excludeCredentials: options.excludeCredentials.map((cred) => ({
      ...cred,
      id: cred.id.toString('base64url'),
    })),
    challengeKey,
  };
}

export async function verifyRegistration(userId, challengeKey, response, nickname) {
  const challengeData = challenges.get(challengeKey);
  if (!challengeData) {
    throw new Error('Challenge not found or expired');
  }

  // Check if challenge is not too old (10 minutes)
  if (Date.now() - challengeData.createdAt > 10 * 60 * 1000) {
    challenges.delete(challengeKey);
    throw new Error('Challenge expired');
  }

  const user = await prisma.user.findUniqueOrThrow({
    where: { userId },
  });

  try {
    // Convert base64url response back to proper format
    const preparedResponse = {
      ...response,
      rawId: Buffer.from(response.rawId, 'base64'),
      response: {
        ...response.response,
        clientDataJSON: Buffer.from(response.response.clientDataJSON, 'base64'),
        attestationObject: response.response.attestationObject
          ? Buffer.from(response.response.attestationObject, 'base64')
          : undefined,
      },
    };

    const verified = await verifyRegistrationResponse({
      response: preparedResponse,
      expectedChallenge: challengeData.challenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
    });

    if (!verified.verified || !verified.registrationInfo) {
      throw new Error('Registration verification failed');
    }

    const { credentialID, credentialPublicKey, counter } = verified.registrationInfo;

    // Store the credential
    const credential = await prisma.webAuthnCredential.create({
      data: {
        credentialId: Buffer.from(credentialID).toString('base64url'),
        userId,
        credentialData: {
          credentialPublicKey: Array.from(credentialPublicKey),
        },
        signCount: counter,
        nickname: nickname || `Passkey registered ${new Date().toLocaleDateString()}`,
      },
    });

    // Clean up challenge
    challenges.delete(challengeKey);

    return credential;
  } catch (err) {
    challenges.delete(challengeKey);
    throw err;
  }
}

export async function getAuthenticationOptions(email) {
  const user = await prisma.user.findUnique({
    where: { email },
  });

  if (!user) {
    // Don't reveal if user exists
    throw new Error('Authentication options not available');
  }

  // Get user's credentials
  const credentials = await prisma.webAuthnCredential.findMany({
    where: { userId: user.userId },
    select: { credentialId: true },
  });

  if (credentials.length === 0) {
    throw new Error('No passkeys registered for this user');
  }

  const options = generateAuthenticationOptions({
    rpID: RP_ID,
    allowCredentials: credentials.map((cred) => ({
      id: Buffer.from(cred.credentialId, 'base64url'),
      type: 'public-key',
    })),
    userVerification: 'preferred',
  });

  // Store challenge
  const challengeKey = `auth_${user.userId}_${Date.now()}`;
  challenges.set(challengeKey, {
    challenge: options.challenge,
    userId: user.userId,
    createdAt: Date.now(),
  });

  // Convert challenge and credential IDs to base64url for the client
  return {
    ...options,
    challenge: options.challenge.toString('base64url'),
    allowCredentials: options.allowCredentials.map((cred) => ({
      ...cred,
      id: cred.id.toString('base64url'),
    })),
    challengeKey,
  };
}

export async function verifyAuthentication(challengeKey, response) {
  const challengeData = challenges.get(challengeKey);
  if (!challengeData) {
    throw new Error('Challenge not found or expired');
  }

  // Check if challenge is not too old (10 minutes)
  if (Date.now() - challengeData.createdAt > 10 * 60 * 1000) {
    challenges.delete(challengeKey);
    throw new Error('Challenge expired');
  }

  const { userId } = challengeData;

  // Get the credential that matches the response ID
  const credentialId = Buffer.from(response.id, 'base64url').toString('base64url');
  const credential = await prisma.webAuthnCredential.findUnique({
    where: { credentialId },
  });

  if (!credential || credential.userId !== userId) {
    challenges.delete(challengeKey);
    throw new Error('Credential not found');
  }

  try {
    // Convert base64url response back to proper format
    const preparedResponse = {
      ...response,
      rawId: Buffer.from(response.rawId, 'base64'),
      response: {
        ...response.response,
        clientDataJSON: Buffer.from(response.response.clientDataJSON, 'base64'),
        authenticatorData: response.response.authenticatorData
          ? Buffer.from(response.response.authenticatorData, 'base64')
          : undefined,
        signature: response.response.signature
          ? Buffer.from(response.response.signature, 'base64')
          : undefined,
      },
    };

    const verified = await verifyAuthenticationResponse({
      response: preparedResponse,
      expectedChallenge: challengeData.challenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      credential: {
        id: Buffer.from(credential.credentialId, 'base64url'),
        publicKey: Buffer.from(credential.credentialData.credentialPublicKey),
        counter: credential.signCount,
      },
    });

    if (!verified.verified) {
      throw new Error('Authentication verification failed');
    }

    // Update sign count to prevent cloned credentials
    await prisma.webAuthnCredential.update({
      where: { credentialId },
      data: {
        signCount: verified.authenticationInfo.newSignCount,
        lastUsedAt: new Date(),
      },
    });

    // Clean up challenge
    challenges.delete(challengeKey);

    const user = await prisma.user.findUniqueOrThrow({
      where: { userId },
      include: { customRoles: true },
    });

    return user;
  } catch (err) {
    challenges.delete(challengeKey);
    throw err;
  }
}

export async function listCredentials(userId) {
  const credentials = await prisma.webAuthnCredential.findMany({
    where: { userId },
    select: {
      credentialId: true,
      nickname: true,
      createdAt: true,
      lastUsedAt: true,
    },
  });

  return credentials;
}

export async function deleteCredential(credentialId, userId) {
  const credential = await prisma.webAuthnCredential.findUniqueOrThrow({
    where: { credentialId },
  });

  if (credential.userId !== userId) {
    throw new Error('Unauthorized');
  }

  await prisma.webAuthnCredential.delete({
    where: { credentialId },
  });
}

export async function hasPasskeys(userId) {
  const count = await prisma.webAuthnCredential.count({
    where: { userId },
  });
  return count > 0;
}
