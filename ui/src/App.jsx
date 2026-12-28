import {useEffect} from "react";
import { BrowserRouter as Router, Redirect, Route, Switch } from "react-router-dom";
import { ToastContainer } from 'react-toastify';

import apiService from "./services/api.service";
import constants from "./common/constants";
import { startOutbox } from "./pages/Documents/outbox";
import { AuthProvider } from "./common/useAuthContext";
import Role from "./common/Role";
import { PrivateRoute } from "./components/PrivateRoute";
import Navigationbar from "./components/Navigation";
import PasscodeResets from "./components/PasscodeResets";

import Login from "./pages/Login";
import Home, { Landing } from "./pages/Home";
import Connect from "./pages/Connect";
import Documents from "./pages/Documents";
import Integrations from "./pages/Integrations";
import Profile from "./pages/Profile";
import Admin from "./pages/Admin";
import ScreenShare from "./pages/ScreenShare";
import Automation from "./pages/Automation";
import NoMatch from "./pages/404";

import "react-toastify/dist/ReactToastify.css";

import "./App.scss"

import { pdfjs } from "react-pdf";
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString(); 

export default function App() {

  useEffect(() => {
    apiService.checkLogin()?.catch(() => {})  // no connection: the saved copies show
    return startOutbox(constants.ROOT_URL)
  }, [])

  return (
    <>
      <AuthProvider>
        <Router>
          <div style={{display: "flex", flexDirection: "column", height: "100%"}}>
            <Navigationbar />
            <PasscodeResets />
            <div style={{flex: "1 1 auto", minHeight: 0, overflow: "auto"}}>
              <Switch>
                <PrivateRoute exact path="/" component={Landing} />
                <PrivateRoute path="/about" component={Home} />
                <PrivateRoute path="/documents/:itemId?" component={Documents} />
                <PrivateRoute path="/connect" component={Connect} />
                <PrivateRoute path="/pair/app" component={Connect} />
                <PrivateRoute path="/pair" component={Connect} />
                <PrivateRoute path="/integrations" component={Integrations} />
                <PrivateRoute path="/profile" component={Profile} />
                <PrivateRoute path="/screenshare" component={ScreenShare} />
                <PrivateRoute path="/automation" component={Automation} />
                <Redirect from="/auto-organize" to="/automation" />
                <PrivateRoute path="/admin" roles={[Role.Admin]} component={Admin} />

                <Route path="/login" component={Login} />
                <Route component={NoMatch} />
              </Switch>
            </div>
          </div>
        </Router>
      </AuthProvider>
      <ToastContainer autoClose={2000} />
    </>
  );
}
