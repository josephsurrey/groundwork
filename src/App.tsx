import { data } from "./data";
import LoginScreen from "./LoginScreen";

export default function App() {
  return (
    <main data-testid="app-shell">
      <LoginScreen auth={data.auth} />
    </main>
  );
}
