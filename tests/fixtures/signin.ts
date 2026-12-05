import { auth } from '../../src/auth';

const [email, password] = process.argv.slice(2);
try {
	await auth.api.signInEmail({ body: { email: email!, password: password! } });
	console.log('SIGNED_IN');
	process.exit(0);
} catch {
	process.exit(1);
}
