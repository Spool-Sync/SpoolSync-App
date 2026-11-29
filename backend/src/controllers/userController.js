import * as userService from '../services/userService.js';
import * as appSettingsService from '../services/appSettingsService.js';

export const REGISTRATION_DISABLED = 'Registration is disabled';

// Public sign-up is closed unless an administrator has turned it on in
// Settings. The services are parameters so the gate can be tested without a
// database.
export function createRegisterHandler({ settings = appSettingsService, users = userService } = {}) {
  return async function register(req, res, next) {
    try {
      if (!(await settings.isRegistrationEnabled())) {
        return res.status(403).json({ error: REGISTRATION_DISABLED, message: REGISTRATION_DISABLED });
      }
      const user = await users.register(req.body);
      res.status(201).json(user);
    } catch (err) {
      next(err);
    }
  };
}

export const register = createRegisterHandler();

export async function login(req, res, next) {
  try {
    const result = await userService.login(req.body);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

export async function logout(req, res) {
  // JWT is stateless; client discards the token
  res.json({ message: 'Logged out' });
}

export async function getMe(req, res) {
  // eslint-disable-next-line no-unused-vars
  const { passwordHash, ...user } = req.user;
  // hasPassword tells the client whether a password change needs the current one.
  res.json(req.user.type === 'user' ? { ...user, hasPassword: Boolean(passwordHash) } : user);
}

export async function updateMe(req, res, next) {
  try {
    // Only a signed-in user changes their own profile; an API token acting for
    // its owner must not change the owner's credentials.
    if (req.user.type !== 'user') {
      return res.status(403).json({ message: 'API tokens cannot change the account profile' });
    }
    const user = await userService.updateOwnProfile(req.user.userId, req.body);
    res.json(user);
  } catch (err) {
    next(err);
  }
}

export async function getPermissions(req, res) {
  const { isSuperAdmin, customRoles = [] } = req.user;
  const permissions = [...new Set(customRoles.flatMap((r) => r.permissions))];
  res.json({
    isSuperAdmin,
    roles: customRoles.map((r) => ({ id: r.id, name: r.name, permissions: r.permissions })),
    permissions,
  });
}

export async function createUser(req, res, next) {
  try {
    const user = await userService.createUser(req.body, req.user);
    res.status(201).json(user);
  } catch (err) {
    next(err);
  }
}

export async function listUsers(req, res, next) {
  try {
    const users = await userService.listUsers();
    res.json(users);
  } catch (err) {
    next(err);
  }
}

export async function getUser(req, res, next) {
  try {
    const user = await userService.getUserById(req.params.userId);
    res.json(user);
  } catch (err) {
    next(err);
  }
}

export async function updateUser(req, res, next) {
  try {
    const user = await userService.updateUser(req.params.userId, req.body, req.user);
    res.json(user);
  } catch (err) {
    next(err);
  }
}

export async function deleteUser(req, res, next) {
  try {
    await userService.deleteUser(req.params.userId, req.user);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}
